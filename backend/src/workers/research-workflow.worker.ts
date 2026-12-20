import {
  NonRetryableJobError,
  type JobContext,
  type ResearchWorkflowJobData,
} from "../queues";
import {
  chunkStorageRepo,
  researchExecutionRepo,
  researchSessionRepo,
} from "../database";
import type { IChunkStorageRepository } from "../entities/chunk-storage/chunkStorageRepo";
import type { IResearchExecutionRepository } from "../entities/research-execution/researchExecutionRepo";
import type { IResearchSessionRepository } from "../entities/research-session/researchSessionRepo";
import { toResearchExecutionError } from "../entities/research-execution/researchExecution";
import { AppError } from "../Error/appError";
import type { ResearchSession } from "../entities/research-session/researchSession";
import {
  LARGE_DOCUMENT_THRESHOLD_BYTES,
  type DocumentLoaderPort,
  type ResearchDocumentFile,
} from "../modules/research-query/research-query.ports";
import { fileService } from "../modules/research-query/object-storage";
import { researchQueryService } from "../modules/research-query/research-query.service";
import {
  logExecutionSummary,
  measurePerformance,
} from "../utils/performance-monitor";


export interface ResearchWorkflowWorkerDeps {
  sessions: Pick<IResearchSessionRepository, "findById" | "updateSession">;
  executions: Pick<
    IResearchExecutionRepository,
    "findByExecutionId" | "setExecutionStatus"
  >;
  chunkStorage: Pick<IChunkStorageRepository, "countByIngestionId">;
  documentLoader?: Pick<DocumentLoaderPort, "isLargeDocument">;
  largeDocumentThresholdBytes: number;
  getDocumentBuffer: (objectName: string) => Promise<Buffer>;
  processQuery: typeof researchQueryService.processResearchQuery;
}

export async function processResearchWorkflowJob(
  job: JobContext<ResearchWorkflowJobData>,
  depsInput: Partial<ResearchWorkflowWorkerDeps> = {},
): Promise<void> {
  const deps: ResearchWorkflowWorkerDeps = {
    sessions: depsInput.sessions ?? researchSessionRepo,
    executions: depsInput.executions ?? researchExecutionRepo,
    chunkStorage: depsInput.chunkStorage ?? chunkStorageRepo,
    documentLoader: depsInput.documentLoader,
    largeDocumentThresholdBytes:
      depsInput.largeDocumentThresholdBytes ?? LARGE_DOCUMENT_THRESHOLD_BYTES,
    getDocumentBuffer:
      depsInput.getDocumentBuffer ??
      ((objectName: string) => fileService.getDocumentBuffer(objectName)),
    processQuery:
      depsInput.processQuery ??
      researchQueryService.processResearchQuery.bind(researchQueryService),
  };
  // Extract execution ID and workflow phase from the queued job.
  const { executionId, phase } = job.payload;

  // Fetch the execution record through IResearchExecutionRepository.
  const execution = await deps.executions.findByExecutionId(executionId);

  // Stop processing permanently if the execution record does not exist.
  if (!execution) {
    throw new NonRetryableJobError(
      `Research execution "${executionId}" was not found.`,
    );
  }

  // Skip execution if it has already been completed.
  if (execution.status === "completed") return;

  let session: ResearchSession | null = null;

  try {
    // Validate that the queued job phase matches the stored execution phase.
    if (!execution.input || execution.input.phase !== phase) {
      throw new AppError(
        `Research job phase "${phase}" does not match the stored execution input.`,
        409,
      );
    }

    // Retrieve the associated research session through IResearchSessionRepository.
    session = await deps.sessions.findById(execution.sessionId.toString());

    // Stop processing if the associated session no longer exists.
    if (!session) {
      throw new AppError(
        "Research session for this execution was not found.",
        404,
      );
    }

    // Skip planning jobs if the session is already waiting for user approval.
    if (
      (phase === "plan" || phase === "replan") &&
      session.getStatus() === "awaiting_plan_approval"
    ) {
      return;
    }

    // Retrieve the uploaded document from object storage when the execution requires it.
    let document: ResearchDocumentFile | undefined;
    if (execution.input.document) {
      const storedDocument = execution.input.document;
      if (
        typeof storedDocument.objectName !== "string" ||
        !storedDocument.objectName.trim()
      ) {
        throw new NonRetryableJobError(
          `Research execution "${executionId}" has invalid document metadata: objectName is missing.`,
        );
      }

      const isLargeIngestDoc = deps.documentLoader
        ? deps.documentLoader.isLargeDocument(storedDocument.sizeBytes)
        : storedDocument.sizeBytes >= deps.largeDocumentThresholdBytes;
      const chunksAlreadySplit =
        isLargeIngestDoc &&
        phase === "execute" &&
        (await deps.chunkStorage.countByIngestionId(executionId)) > 0;

      // Skip re-downloading large files from object storage on retry when chunks are already committed,
      // and defer large-file download in execute phase to extractDocument inside IngestionGraphWorkflow.
      const buffer =
        chunksAlreadySplit || (isLargeIngestDoc && phase === "execute")
          ? Buffer.alloc(0)
          : await deps.getDocumentBuffer(storedDocument.objectName.trim());

      // Prevent processing an empty document when buffer download was required.
      if (!chunksAlreadySplit && !(isLargeIngestDoc && phase === "execute") && buffer.length === 0) {
        throw new Error(
          `Stored research document "${storedDocument.originalName}" is empty.`,
        );
      }

      // Reconstruct the document object expected by the research service.
      document = {
        originalname: storedDocument.originalName,
        mimetype: storedDocument.mimeType,
        size: storedDocument.sizeBytes,
        buffer,
      };
    }

    // Mark the execution as processing before starting the workflow.
    await deps.executions.setExecutionStatus(
      executionId,
      "processing",
      null,
    );

    const resolvedSession = session;
    const resolvedDocument = document;

    // Execute the appropriate LangGraph workflow and measure total worker workflow time (excluding queue wait).
    await measurePerformance(
      "ResearchWorkflow",
      executionId,
      () =>
        deps.processQuery(
          resolvedSession.getUserId().toString(),
          execution.input.query,
          execution.input.pastedText,
          resolvedDocument,
          execution.input.conversationHistory,
          {
            action:
              phase === "execute"
                ? "approve_plan"
                : phase === "replan"
                  ? "edit_plan"
                  : "generate_plan",
            userPlanEdits: execution.input.userPlanEdits,
            sessionId: resolvedSession.getId().toString(),
            executionId,
            requestId: execution.requestId,
            executeInWorker: true,
          },
        ),
      job.queueWaitMs !== undefined ? { queueWaitMs: job.queueWaitMs } : undefined,
    );
  } catch (error: unknown) {
    // Normalize the error into a consistent execution error structure.
    const executionError = toResearchExecutionError(error);

    // Extract the HTTP status code when available.
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;

    // Determine whether the error can be retried automatically.
    const retryable =
      !(error instanceof NonRetryableJobError) &&
      (statusCode === undefined ||
        statusCode === 408 ||
        statusCode === 409 ||
        statusCode === 429 ||
        statusCode >= 500);

    // Check whether the current attempt is the final allowed attempt.
    const terminal = !retryable || job.attemptNumber >= job.maxAttempts;

    // Mark the execution as failed permanently or pending for another retry.
    await deps.executions.setExecutionStatus(
      executionId,
      terminal ? "failed" : "pending",
      executionError,
    );

    // Mark the research session as failed when no more retries are possible.
    if (terminal && session) {
      session.failSession();
      await deps.sessions.updateSession(session);
    }

    // Prevent the queue broker from retrying errors that are not recoverable.
    if (!retryable) {
      if (error instanceof NonRetryableJobError) throw error;
      throw new NonRetryableJobError(executionError.message);
    }

    // Re-throw retryable errors so the queue broker can apply its retry strategy.
    throw error;
  } finally {
    logExecutionSummary(executionId);
  }
}

export const processResearchWorkflow = (
  job: JobContext<ResearchWorkflowJobData>,
): Promise<void> => processResearchWorkflowJob(job);



