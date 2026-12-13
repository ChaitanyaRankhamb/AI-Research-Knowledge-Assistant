import { Job, UnrecoverableError } from "bullmq";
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
import { DocumentLoader } from "../modules/research-query/langchain/document-loader";
import { fileService } from "../modules/research-query/object-storage";
import { researchQueryService } from "../modules/research-query/research-query.service";
import type { ResearchWorkflowJobData } from "../queues/research-workflow.queue";


export interface ResearchWorkflowWorkerDeps {
  sessions: Pick<IResearchSessionRepository, "findById" | "updateSession">;
  executions: Pick<
    IResearchExecutionRepository,
    "findByExecutionId" | "setExecutionStatus"
  >;
  chunkStorage: Pick<IChunkStorageRepository, "countByIngestionId">;
  getDocumentBuffer: (objectName: string) => Promise<Buffer>;
  processQuery: typeof researchQueryService.processResearchQuery;
}

export async function processResearchWorkflowJob(
  job: Job<ResearchWorkflowJobData>,
  depsInput: Partial<ResearchWorkflowWorkerDeps> = {},
): Promise<void> {
  const deps: ResearchWorkflowWorkerDeps = {
    sessions: depsInput.sessions ?? researchSessionRepo,
    executions: depsInput.executions ?? researchExecutionRepo,
    chunkStorage: depsInput.chunkStorage ?? chunkStorageRepo,
    getDocumentBuffer:
      depsInput.getDocumentBuffer ??
      ((objectName: string) => fileService.getDocumentBuffer(objectName)),
    processQuery:
      depsInput.processQuery ??
      researchQueryService.processResearchQuery.bind(researchQueryService),
  };
  // Extract execution ID and workflow phase from the queued job.
  const { executionId, phase } = job.data;

  // Fetch the execution record through IResearchExecutionRepository.
  const execution = await deps.executions.findByExecutionId(executionId);

  // Stop processing permanently if the execution record does not exist.
  if (!execution) {
    throw new UnrecoverableError(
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
    let document;
    if (execution.input.document) {
      const storedDocument = execution.input.document;
      if (
        typeof storedDocument.objectName !== "string" ||
        !storedDocument.objectName.trim()
      ) {
        throw new UnrecoverableError(
          `Research execution "${executionId}" has invalid document metadata: objectName is missing.`,
        );
      }

      const isLargeIngestDoc =
        storedDocument.sizeBytes >=
        DocumentLoader.LARGE_DOCUMENT_THRESHOLD_BYTES;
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

    // Execute the appropriate LangGraph workflow based on the requested phase.
    await deps.processQuery(
      session.getUserId().toString(),
      execution.input.query,
      execution.input.pastedText,
      document,
      execution.input.conversationHistory,
      {
        action:
          phase === "execute"
            ? "approve_plan"
            : phase === "replan"
              ? "edit_plan"
              : "generate_plan",
        userPlanEdits: execution.input.userPlanEdits,
        sessionId: session.getId().toString(),
        executionId,
        requestId: execution.requestId,
        executeInWorker: true,
      },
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
      !(error instanceof UnrecoverableError) &&
      (statusCode === undefined ||
        statusCode === 408 ||
        statusCode === 409 ||
        statusCode === 429 ||
        statusCode >= 500);

    // Check whether the current attempt is the final allowed attempt.
    const attempts = job.opts.attempts ?? 1;
    const terminal = !retryable || job.attemptsMade + 1 >= attempts;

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

    // Prevent BullMQ from retrying errors that are not recoverable.
    if (!retryable) {
      if (error instanceof UnrecoverableError) throw error;
      throw new UnrecoverableError(executionError.message);
    }

    // Re-throw retryable errors so BullMQ can apply its retry strategy.
    throw error;
  }
}

export const processResearchWorkflow = (
  job: Job<ResearchWorkflowJobData>,
): Promise<void> => processResearchWorkflowJob(job);



