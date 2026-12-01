
import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  PlanApprovalStatus,
  ResearchPlanStep,
} from "./research-state";
import type { ResearchDocumentFile } from "./langchain/document-loader";
import { researchPlanVersionRepository } from "../../database/mongo/research-plan/researchPlanVersionModelRepo";
import { researchExecutionRepository } from "../../database/mongo/research-execution/researchExecutionModelRepo";
import type { ResearchExecutionInput } from "../../entities/research-execution/researchExecution";
import { enqueueResearchWorkflow } from "../../queues/research-workflow.queue";
import { AppError } from "../../Error/appError";
import { researchQueryPlanService } from "./research-query-plan.service";
import { researchQueryDocumentService } from "./research-query-document.service";
import { researchQueryWorkerService } from "./research-query-worker.service";
import { researchQuerySessionService } from "./research-query-session.service";

export interface ProcessResearchQueryOptions {
  action?: "generate_plan" | "edit_plan" | "approve_plan" | "auto";
  userPlanEdits?: string;
  researchPlan?: ResearchPlanStep[];
  planApprovalStatus?: PlanApprovalStatus;
  sessionId?: string;
  executionId?: string;
  requestId?: string;
  executeInWorker?: boolean;
}

class ResearchQueryService {
  public async processResearchQuery(
    userId: string,
    query: string | undefined,
    pastedText: string | undefined,
    document: ResearchDocumentFile | undefined,
    conversationHistory: ChatMessage[] = [],
    options?: ProcessResearchQueryOptions,
  ): Promise<unknown> {
    // Normalize incoming text to avoid processing unnecessary whitespace.
    const cleanQuery = query?.trim();
    const cleanPastedText = pastedText?.trim();
    const userPlanEdits = options?.userPlanEdits?.trim();

    // Calculate the pasted text size in bytes for document threshold checks.
    const pastedTextSizeBytes = cleanPastedText
      ? Buffer.byteLength(cleanPastedText, "utf-8")
      : 0;

    // Determine whether the request needs plan approval, editing, or execution.
    const planApprovalStatus: PlanApprovalStatus =
      options?.action === "approve_plan" ||
      options?.planApprovalStatus === "approved"
        ? "approved"
        : options?.action === "edit_plan" ||
            Boolean(userPlanEdits) ||
            options?.planApprovalStatus === "edit_requested"
          ? "edit_requested"
          : "awaiting_approval";

    console.log("[ResearchQueryService] Processing request:", {
      hasQuery: Boolean(cleanQuery),
      hasDocument: Boolean(document),
      documentSize: document?.size,
      hasPastedText: Boolean(cleanPastedText),
      pastedTextBytes: pastedTextSizeBytes,
      historyLength: conversationHistory.length,
      planApprovalStatus,
      hasUserEdits: Boolean(userPlanEdits),
      existingPlanLength: options?.researchPlan?.length || 0,
    });

    // Identify actions that modify or approve an existing research plan.
    const isPlanAction =
      options?.action === "approve_plan" || options?.action === "edit_plan";

    // Reject requests that contain neither research input nor a plan action.
    if (
      !cleanQuery &&
      !document &&
      !cleanPastedText &&
      !options?.researchPlan?.length &&
      !isPlanAction
    ) {
      console.log("Condition: Invalid request - No input provided.");
      throw new Error(
        "Please provide a search query, a document, or pasted text.",
      );
    }

    const isApprovalAction =
      options?.action === "approve_plan" || options?.action === "edit_plan";

    // Prepare the user message according to the requested action.
    const userMessageContent =
      options?.action === "approve_plan"
        ? undefined
        : options?.action === "edit_plan"
          ? userPlanEdits
          : cleanQuery ||
            cleanPastedText ||
            (document ? `Uploaded document: ${document.originalname}` : undefined);

    // Look up an existing execution to make repeated requests idempotent.
    const existingRequestExecution =
      !options?.executeInWorker && options?.requestId
        ? await researchExecutionRepository.findByRequestId(options.requestId)
        : null;

    // Prevent a request ID from being reused across different sessions.
    if (
      existingRequestExecution &&
      options?.sessionId &&
      existingRequestExecution.sessionId.toString() !== options.sessionId
    ) {
      throw new AppError(
        "Request ID is already associated with another session.",
        409,
      );
    }

    // Resolve an existing session or create a new one when required.
    const session =
      await researchQuerySessionService.resolveSession({
        userId,
        userMessageContent,
        cleanQuery,
        cleanPastedText,
        document,
        isApprovalAction,
        options,
        existingRequestExecution,
      });

    const isPlanEdit = options?.action === "edit_plan";

    // Reuse an existing execution instead of creating unnecessary records.
    let execution =
      existingRequestExecution ??
      (options?.executionId && (!isPlanEdit || options.executeInWorker)
        ? await researchExecutionRepository.findByExecutionId(
            options.executionId,
          )
        : null);

    // Find the relevant plan version for an approval request.
    const approvalPlanVersionId =
      session.getPendingPlanVersionId() ?? session.getActivePlanVersionId();

    if (
      !execution &&
      options?.action === "approve_plan" &&
      approvalPlanVersionId
    ) {
      execution = await researchExecutionRepository.findBySessionAndPlanVersion(
        session.getId().toString(),
        approvalPlanVersionId,
      );
    }

    // Ensure the execution belongs to the resolved research session.
    if (
      execution &&
      execution.sessionId.toString() !== session.getId().toString()
    ) {
      throw new AppError(
        "Research execution does not belong to this session.",
        409,
      );
    }

    // Return the existing execution state when it is already running or completed.
    if (
      execution &&
      !options?.executeInWorker &&
      (execution.status === "processing" || execution.status === "completed")
    ) {
      return {
        accepted: true,
        status: execution.status,
        planApprovalStatus,
        sessionId: session.getId().toString(),
        executionId: execution.executionId,
        requestId: execution.requestId,
      };
    }

    // Workers must process an existing execution rather than create a new one.
    if (!execution && options?.executeInWorker) {
      throw new AppError(
        `Research execution "${options.executionId ?? ""}" was not found.`,
        404,
      );
    }

    // Create or retrieve an execution record for a new request.
    if (!execution) {
      const generatedExecutionId = options?.executionId ?? randomUUID();
      const requestId =
        options?.requestId ?? generatedExecutionId;

      execution = await researchExecutionRepository.createOrFind({
        executionId: generatedExecutionId,
        requestId,
        sessionId: session.getId().toString(),
      });
    }

    const executionId = execution.executionId;

    // Retrieve the parent execution when editing an existing plan.
    const parentPlanExecution =
      !options?.executeInWorker &&
      options?.action === "edit_plan" &&
      session.getPendingPlanVersionId()
        ? await researchExecutionRepository.findBySessionAndPlanVersion(
            session.getId().toString(),
            session.getPendingPlanVersionId()!,
          )
        : null;

    let executionResearchPlan = options?.researchPlan || [];

    // Reuse previously uploaded document metadata when available.
    let documentInput =
      execution.input?.document ?? parentPlanExecution?.input?.document ?? null;

    // Upload a new document to MinIO only when no previous reference exists.
    if (document && !options?.executeInWorker && !documentInput) {
      documentInput = await researchQueryDocumentService.uploadDocument(
        userId,
        executionId,
        document,
      );
    }

    if (
      options?.action === "approve_plan" ||
      options?.planApprovalStatus === "approved"
    ) {
      // Approve the pending plan before starting research execution.
      await researchQueryPlanService.approvePendingPlan(session, userId);

      const activePlanVersionId = session.getActivePlanVersionId();

      if (!activePlanVersionId) {
        throw new AppError("Approved research plan could not be loaded.", 409);
      }

      // Load the approved plan version from MongoDB.
      const activePlanVersion =
        await researchPlanVersionRepository.findById(activePlanVersionId);

      if (!activePlanVersion) {
        throw new AppError("Approved research plan was not found.", 404);
      }

      // Link the execution to the approved plan version when necessary.
      if (execution.planVersionId?.toString() !== activePlanVersionId) {
        await researchExecutionRepository.setPlanVersion(
          executionId,
          activePlanVersionId,
        );
      }

      // Convert stored plan steps into the format expected by the workflow.
      executionResearchPlan = activePlanVersion.getSteps().map((step) => ({
        id: step.stepId,
        title: step.title,
        description: step.description,
        dependsOn: step.dependsOn ?? [],
        status: "pending",
      }));
    } else if (
      options?.action === "edit_plan" &&
      executionResearchPlan.length === 0 &&
      session.getPendingPlanVersionId()
    ) {
      // Load the existing pending plan when the user requests modifications.
      const pendingPlan = await researchPlanVersionRepository.findById(
        session.getPendingPlanVersionId()!,
      );

      if (pendingPlan) {
        executionResearchPlan = pendingPlan.getSteps().map((step) => ({
          id: step.stepId,
          title: step.title,
          description: step.description,
          dependsOn: step.dependsOn ?? [],
          status: "pending",
        }));
      }
    }

    if (!options?.executeInWorker) {
      // Determine which workflow phase the background job should execute.
      const phase =
        planApprovalStatus === "approved"
          ? "execute"
          : planApprovalStatus === "edit_requested"
            ? "replan"
            : "plan";

      // Prepare and persist the complete execution input for the worker.
      const input: ResearchExecutionInput = {
        query:
          cleanQuery ??
          execution.input?.query ??
          parentPlanExecution?.input?.query ??
          session.getInitialQuery(),
        pastedText:
          cleanPastedText ??
          execution.input?.pastedText ??
          parentPlanExecution?.input?.pastedText,
        userPlanEdits: userPlanEdits ?? execution.input?.userPlanEdits,
        planApprovalStatus,
        phase,
        conversationHistory,
        document: documentInput,
      };

      await researchExecutionRepository.updateInput(executionId, input);

      // Avoid scheduling duplicate jobs for an existing request.
      if (existingRequestExecution) {
        if (
          existingRequestExecution.status === "processing" ||
          existingRequestExecution.status === "completed" ||
          existingRequestExecution.status === "failed" ||
          ((phase === "plan" || phase === "replan") &&
            session.getStatus() === "awaiting_plan_approval")
        ) {
          return {
            accepted: true,
            status: existingRequestExecution.status,
            planApprovalStatus,
            sessionId: session.getId().toString(),
            executionId,
            requestId: execution.requestId,
          };
        }
      }

      // Mark the execution as pending before adding it to BullMQ.
      await researchExecutionRepository.setExecutionStatus(
        executionId,
        "pending",
        null,
      );

      try {
        // Enqueue the research workflow for asynchronous background processing.
        await enqueueResearchWorkflow({
          executionId,
          phase,
          retryCount: execution.retryCount ?? 0,
        });
      } catch (error: unknown) {
        // Mark the execution as failed if the job cannot be scheduled.
        await researchExecutionRepository.setExecutionStatus(
          executionId,
          "failed",
          {
            message:
              error instanceof Error
                ? `Research job could not be queued: ${error.message}`
                : "Research job could not be queued.",
            name: error instanceof Error ? error.name : undefined,
            occurredAt: new Date(),
          },
        );

        throw error;
      }

      // Return immediately while the worker processes the research request.
      return {
        accepted: true,
        status: "pending",
        planApprovalStatus,
        sessionId: session.getId().toString(),
        executionId,
        requestId: execution.requestId,
      };
    }

    // Execute the research workflow directly when already inside a worker.
    return researchQueryWorkerService.execute({
      userId,
      query: cleanQuery,
      pastedText: cleanPastedText,
      pastedTextSizeBytes,
      document,
      conversationHistory,
      planApprovalStatus,
      userPlanEdits,
      executionResearchPlan,
      session,
      execution,
      executeInWorker: Boolean(options?.executeInWorker),
    });
  }
}

export const researchQueryService = new ResearchQueryService();
