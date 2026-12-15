import { createHash, randomUUID } from "node:crypto";
import type {
  ChatMessage,
  PlanApprovalStatus,
  ResearchPlanStep,
} from "./research-state";
import type { ResearchDocumentFile } from "./research-query.ports";
import {
  idempotencyRecordRepo,
  researchExecutionRepo,
  researchMessageRepo,
  researchPlanVersionRepo,
  researchSessionRepo,
  runInTransaction,
} from "../../database";
import type {
  TransactionRunner,
  TransactionSession,
} from "../../entities/common/persistence";
import {
  DuplicateIdempotencyRecordError,
  type IdempotencyOperationType,
  type IdempotencyRecord,
} from "../../entities/idempotency-records/idempotencyRecord";
import type { IIdempotencyRecordRepository } from "../../entities/idempotency-records/idempotencyRecordRepo";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";
import type { IResearchMessageRepository } from "../../entities/research-message/researchMessageRepo";
import type { IResearchPlanVersionRepository } from "../../entities/research-plan/researchPlanRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import type { ResearchExecutionInput } from "../../entities/research-execution/researchExecution";
import {
  researchWorkflowQueue,
  type ResearchWorkflowPhase,
  type ResearchWorkflowQueuePort,
} from "../../queues";
import { AppError } from "../../Error/appError";
import { researchQueryPlanService } from "./research-query-plan.service";
import {
  researchQueryDocumentService,
  type ResearchDocumentInput,
} from "./research-query-document.service";
import {
  researchQueryWorkerService,
  type ExecuteResearchWorkerOptions,
} from "./research-query-worker.service";
import type { ResearchSession } from "../../entities/research-session/researchSession";
import {
  researchQuerySessionService,
  type ResearchQuerySessionService,
} from "./research-query-session.service";
import { researchExecutionService } from "../research-execution/research-execution.service";

export interface ProcessResearchQueryOptions {
  action?: "generate_plan" | "edit_plan" | "approve_plan" | "auto";
  userPlanEdits?: string;
  researchPlan?: ResearchPlanStep[];
  planApprovalStatus?: PlanApprovalStatus;
  sessionId?: string;
  executionId?: string;
  requestId?: string;
  idempotencyKey?: string;
  requestHash?: string;
  executeInWorker?: boolean;
}

export function computeResearchRequestHash(input: {
  action?: string;
  query?: string;
  pastedText?: string;
  userPlanEdits?: string;
  researchPlan?: ResearchPlanStep[];
  conversationHistory?: ChatMessage[];
  sessionId?: string;
  executionId?: string;
  document?: Pick<
    ResearchDocumentFile,
    "originalname" | "mimetype" | "size" | "buffer"
  >;
}): string {
  const canonicalPayload = {
    action: input.action ?? "generate_plan",
    query: input.query?.trim() || null,
    pastedText: input.pastedText?.trim() || null,
    userPlanEdits: input.userPlanEdits?.trim() || null,
    sessionId: input.sessionId?.trim() || null,
    executionId: input.executionId?.trim() || null,
    researchPlan: input.researchPlan ?? [],
    conversationHistory: input.conversationHistory ?? [],
    document: input.document
      ? {
          originalname: input.document.originalname,
          mimetype: input.document.mimetype,
          size: input.document.size,
          contentHash: createHash("sha256")
            .update(input.document.buffer)
            .digest("hex"),
        }
      : null,
  };

  return createHash("sha256")
    .update(JSON.stringify(canonicalPayload))
    .digest("hex");
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof DuplicateIdempotencyRecordError;
}

export type ResearchQueryExecutionPort = Pick<
  IResearchExecutionRepository,
  | "setExecutionStatus"
  | "findBySessionAndPlanVersion"
  | "findByExecutionId"
  | "findByRequestId"
  | "createOrFind"
  | "setPlanVersion"
  | "updateInput"
>;

export type ResearchQueryIdempotencyPort = Pick<
  IIdempotencyRecordRepository,
  "findByScope" | "createRecord"
>;

export interface ResearchQueryDocumentServicePort {
  uploadDocument(
    userId: string,
    executionId: string | undefined,
    document: ResearchDocumentFile,
  ): Promise<ResearchDocumentInput>;
}

export interface ResearchQueryPlanServicePort {
  approvePendingPlan(
    session: ResearchSession,
    userId: string,
    outerDbSession?: TransactionSession,
  ): Promise<void>;
}

export interface ResearchQueryWorkerServicePort {
  execute(options: ExecuteResearchWorkerOptions): Promise<unknown>;
}

export class ResearchQueryService {
  private readonly sessions: Pick<IResearchSessionRepository, "findById">;
  private readonly messages: Pick<
    IResearchMessageRepository,
    "findAssistantResponseByExecutionId"
  >;
  private readonly plans: Pick<IResearchPlanVersionRepository, "findById">;
  private readonly executions: ResearchQueryExecutionPort;
  private readonly idempotencyRecords: ResearchQueryIdempotencyPort;
  private readonly runTransaction: TransactionRunner;
  private readonly workflowQueue: Pick<ResearchWorkflowQueuePort, "enqueue">;
  private readonly sessionService: Pick<
    ResearchQuerySessionService,
    "resolveSession"
  >;
  private readonly retryExecution: (
    userId: string,
    executionId: string,
  ) => Promise<{
    executionId: string;
    requestId: string;
    status: "pending";
  }>;
  private readonly documentService: ResearchQueryDocumentServicePort;
  private readonly planService: ResearchQueryPlanServicePort;
  private readonly workerService: ResearchQueryWorkerServicePort;

  constructor(
    deps: {
      sessions?: Pick<IResearchSessionRepository, "findById">;
      messages?: Pick<
        IResearchMessageRepository,
        "findAssistantResponseByExecutionId"
      >;
      plans?: Pick<IResearchPlanVersionRepository, "findById">;
      executions?: ResearchQueryExecutionPort;
      idempotencyRecords?: ResearchQueryIdempotencyPort;
      runTransaction?: TransactionRunner;
      workflowQueue?: Pick<ResearchWorkflowQueuePort, "enqueue">;
      sessionService?: Pick<ResearchQuerySessionService, "resolveSession">;
      retryExecution?: (
        userId: string,
        executionId: string,
      ) => Promise<{
        executionId: string;
        requestId: string;
        status: "pending";
      }>;
      documentService?: ResearchQueryDocumentServicePort;
      planService?: ResearchQueryPlanServicePort;
      workerService?: ResearchQueryWorkerServicePort;
    } = {},
  ) {
    this.sessions = deps.sessions ?? researchSessionRepo;
    this.messages = deps.messages ?? researchMessageRepo;
    this.plans = deps.plans ?? researchPlanVersionRepo;
    this.executions = deps.executions ?? researchExecutionRepo;
    this.idempotencyRecords = deps.idempotencyRecords ?? idempotencyRecordRepo;
    this.runTransaction = deps.runTransaction ?? runInTransaction;
    this.workflowQueue = deps.workflowQueue ?? researchWorkflowQueue;
    this.sessionService = deps.sessionService ?? researchQuerySessionService;
    this.retryExecution =
      deps.retryExecution ??
      ((uid, eid) => researchExecutionService.retry(uid, eid));
    this.documentService = deps.documentService ?? researchQueryDocumentService;
    this.planService = deps.planService ?? researchQueryPlanService;
    this.workerService = deps.workerService ?? researchQueryWorkerService;
  }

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
      throw new AppError(
        "Please provide a search query, a document, or pasted text.",
        400,
      );
    }

    // Worker invocations execute directly without HTTP idempotency.
    if (options?.executeInWorker) {
      return this.executeInWorkerWorkflow({
        userId,
        cleanQuery,
        cleanPastedText,
        pastedTextSizeBytes,
        document,
        conversationHistory,
        planApprovalStatus,
        userPlanEdits,
        options,
      });
    }

    const idempotencyKey = options?.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new AppError("Idempotency-Key header is required.", 400);
    }

    const operation: IdempotencyOperationType =
      options?.action ?? "generate_plan";
    const scopeSessionId = options?.sessionId?.trim() || undefined;
    const requestHash =
      options?.requestHash ??
      computeResearchRequestHash({
        action: operation,
        query: cleanQuery,
        pastedText: cleanPastedText,
        userPlanEdits,
        researchPlan: options?.researchPlan,
        conversationHistory,
        sessionId: scopeSessionId,
        executionId:
          operation === "approve_plan" ? options?.executionId : undefined,
        document,
      });

    // Fast-path check for an already persisted idempotency key before uploading or opening a transaction.
    const existingRecord = await this.idempotencyRecords.findByScope({
      idempotencyKey,
      userId,
      sessionId: scopeSessionId,
      operation,
    });

    if (existingRecord) {
      existingRecord.assertMatchingPayload(requestHash);
      return this.resolveExistingIdempotencyRequest(existingRecord, {
        userId,
        planApprovalStatus,
      });
    }

    // Upload document to MinIO BEFORE opening the MongoDB transaction so no
    // external object-storage I/O happens inside the transaction.
    const preloadedDocumentInput = await this.resolveOrUploadDocumentBeforeTx({
      userId,
      document,
      operation,
      scopeSessionId,
      executionId: options?.executionId,
    });

    let txResult:
      | {
          alreadyActive: true;
          responsePayload: Record<string, unknown>;
        }
      | {
          alreadyActive: false;
          executionId: string;
          phase: ResearchWorkflowPhase;
          retryCount: number;
          sessionId: string;
          requestId: string;
        };

    try {
      txResult = await this.runTransaction(async (dbSession) =>
        this.persistRequestTransaction({
          dbSession,
          userId,
          cleanQuery,
          cleanPastedText,
          document,
          preloadedDocumentInput,
          conversationHistory,
          planApprovalStatus,
          userPlanEdits,
          options,
          idempotencyKey,
          scopeSessionId,
          operation,
          requestHash,
        }),
      );
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        const winnerRecord = await this.idempotencyRecords.findByScope({
          idempotencyKey,
          userId,
          sessionId: scopeSessionId,
          operation,
        });

        if (winnerRecord) {
          winnerRecord.assertMatchingPayload(requestHash);
          return this.resolveExistingIdempotencyRequest(winnerRecord, {
            userId,
            planApprovalStatus,
          });
        }
      }

      throw error;
    }

    if (txResult.alreadyActive) {
      return txResult.responsePayload;
    }

    try {
      // Enqueue the research workflow after MongoDB transaction commit.
      await this.workflowQueue.enqueue({
        executionId: txResult.executionId,
        phase: txResult.phase,
        retryCount: txResult.retryCount,
      });
    } catch (error: unknown) {
      // Mark the execution as failed if the job cannot be scheduled.
      await this.executions.setExecutionStatus(
        txResult.executionId,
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

    return {
      accepted: true,
      status: "pending",
      planApprovalStatus,
      sessionId: txResult.sessionId,
      executionId: txResult.executionId,
      requestId: txResult.requestId,
    };
  }

  private async resolveOrUploadDocumentBeforeTx(params: {
    userId: string;
    document: ResearchDocumentFile | undefined;
    operation: IdempotencyOperationType;
    scopeSessionId?: string;
    executionId?: string;
  }): Promise<ResearchDocumentInput | null> {
    const { userId, document, operation, scopeSessionId, executionId } = params;

    if (!document || operation === "approve_plan") {
      return null;
    }

    if (operation === "edit_plan" && scopeSessionId) {
      const existingSession = await this.sessions.findById(scopeSessionId);
      if (
        existingSession &&
        existingSession.getUserId().toString() === userId &&
        existingSession.getPendingPlanVersionId()
      ) {
        const parentPlanExecution =
          await this.executions.findBySessionAndPlanVersion(
            scopeSessionId,
            existingSession.getPendingPlanVersionId()!,
          );
        if (parentPlanExecution?.input?.document) {
          return parentPlanExecution.input.document;
        }
      }
    }

    if (executionId) {
      const existingExecution =
        await this.executions.findByExecutionId(executionId);
      if (existingExecution?.input?.document) {
        return existingExecution.input.document;
      }
    }

    return this.documentService.uploadDocument(
      userId,
      undefined,
      document,
    );
  }

  private async persistRequestTransaction(params: {
    dbSession: TransactionSession;
    userId: string;
    cleanQuery: string | undefined;
    cleanPastedText: string | undefined;
    document: ResearchDocumentFile | undefined;
    preloadedDocumentInput: ResearchDocumentInput | null;
    conversationHistory: ChatMessage[];
    planApprovalStatus: PlanApprovalStatus;
    userPlanEdits: string | undefined;
    options?: ProcessResearchQueryOptions;
    idempotencyKey: string;
    scopeSessionId?: string;
    operation: IdempotencyOperationType;
    requestHash: string;
  }): Promise<
    | {
        alreadyActive: true;
        responsePayload: Record<string, unknown>;
      }
    | {
        alreadyActive: false;
        executionId: string;
        phase: ResearchWorkflowPhase;
        retryCount: number;
        sessionId: string;
        requestId: string;
      }
  > {
    const {
      dbSession,
      userId,
      cleanQuery,
      cleanPastedText,
      document,
      preloadedDocumentInput,
      conversationHistory,
      planApprovalStatus,
      userPlanEdits,
      options,
      idempotencyKey,
      scopeSessionId,
      operation,
      requestHash,
    } = params;

    const isApprovalAction =
      options?.action === "approve_plan" || options?.action === "edit_plan";

    const userMessageContent =
      options?.action === "approve_plan"
        ? undefined
        : options?.action === "edit_plan"
          ? userPlanEdits
          : cleanQuery ||
            cleanPastedText ||
            (document ? `Uploaded document: ${document.originalname}` : undefined);

    const existingRequestExecution = options?.requestId
      ? await this.executions.findByRequestId(
          options.requestId,
          dbSession,
        )
      : null;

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

    const session = await this.sessionService.resolveSession({
      userId,
      userMessageContent,
      cleanQuery,
      cleanPastedText,
      document,
      isApprovalAction,
      options,
      existingRequestExecution,
      dbSession,
    });

    const isPlanEdit = options?.action === "edit_plan";

    let execution =
      existingRequestExecution ??
      (options?.executionId && !isPlanEdit
        ? await this.executions.findByExecutionId(
            options.executionId,
            dbSession,
          )
        : null);

    const approvalPlanVersionId =
      session.getPendingPlanVersionId() ?? session.getActivePlanVersionId();

    if (
      !execution &&
      options?.action === "approve_plan" &&
      approvalPlanVersionId
    ) {
      execution = await this.executions.findBySessionAndPlanVersion(
        session.getId().toString(),
        approvalPlanVersionId,
        dbSession,
      );
    }

    if (
      execution &&
      execution.sessionId.toString() !== session.getId().toString()
    ) {
      throw new AppError(
        "Research execution does not belong to this session.",
        409,
      );
    }

    if (
      execution &&
      (execution.status === "processing" || execution.status === "completed")
    ) {
      await this.idempotencyRecords.createRecord(
        {
          idempotencyKey,
          userId,
          sessionId: scopeSessionId,
          operation,
          requestHash,
          executionId: execution.executionId,
        },
        dbSession,
      );

      return {
        alreadyActive: true,
        responsePayload: {
          accepted: true,
          status: execution.status,
          planApprovalStatus,
          sessionId: session.getId().toString(),
          executionId: execution.executionId,
          requestId: execution.requestId,
        },
      };
    }

    if (!execution) {
      const generatedExecutionId = options?.executionId ?? randomUUID();
      const requestId = options?.requestId ?? generatedExecutionId;

      execution = await this.executions.createOrFind(
        {
          executionId: generatedExecutionId,
          requestId,
          sessionId: session.getId().toString(),
        },
        dbSession,
      );
    }

    const executionId = execution.executionId;

    const parentPlanExecution =
      options?.action === "edit_plan" && session.getPendingPlanVersionId()
        ? await this.executions.findBySessionAndPlanVersion(
            session.getId().toString(),
            session.getPendingPlanVersionId()!,
            dbSession,
          )
        : null;

    const documentInput =
      preloadedDocumentInput ??
      execution.input?.document ??
      parentPlanExecution?.input?.document ??
      null;

    if (
      options?.action === "approve_plan" ||
      options?.planApprovalStatus === "approved"
    ) {
      await this.planService.approvePendingPlan(
        session,
        userId,
        dbSession,
      );

      const activePlanVersionId = session.getActivePlanVersionId();
      if (!activePlanVersionId) {
        throw new AppError("Approved research plan could not be loaded.", 409);
      }

      const activePlanVersion = await this.plans.findById(
        activePlanVersionId,
        dbSession,
      );

      if (!activePlanVersion) {
        throw new AppError("Approved research plan was not found.", 404);
      }

      if (execution.planVersionId?.toString() !== activePlanVersionId) {
        await this.executions.setPlanVersion(
          executionId,
          activePlanVersionId,
          dbSession,
        );
      }
    }

    const phase: ResearchWorkflowPhase =
      planApprovalStatus === "approved"
        ? "execute"
        : planApprovalStatus === "edit_requested"
          ? "replan"
          : "plan";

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

    await this.executions.updateInput(executionId, input, dbSession);

    if (
      existingRequestExecution &&
      (existingRequestExecution.status === "processing" ||
        existingRequestExecution.status === "completed" ||
        existingRequestExecution.status === "failed" ||
        ((phase === "plan" || phase === "replan") &&
          session.getStatus() === "awaiting_plan_approval"))
    ) {
      await this.idempotencyRecords.createRecord(
        {
          idempotencyKey,
          userId,
          sessionId: scopeSessionId,
          operation,
          requestHash,
          executionId,
        },
        dbSession,
      );

      return {
        alreadyActive: true,
        responsePayload: {
          accepted: true,
          status: existingRequestExecution.status,
          planApprovalStatus,
          sessionId: session.getId().toString(),
          executionId,
          requestId: execution.requestId,
        },
      };
    }

    await this.executions.setExecutionStatus(
      executionId,
      "pending",
      null,
      dbSession,
    );

    // Insert the idempotency record atomically inside the same transaction so
    // concurrent duplicate inserts trigger DuplicateIdempotencyRecordError and roll back cleanly.
    await this.idempotencyRecords.createRecord(
      {
        idempotencyKey,
        userId,
        sessionId: scopeSessionId,
        operation,
        requestHash,
        executionId,
      },
      dbSession,
    );

    return {
      alreadyActive: false,
      executionId,
      phase,
      retryCount: execution.retryCount ?? 0,
      sessionId: session.getId().toString(),
      requestId: execution.requestId,
    };
  }

  private async resolveExistingIdempotencyRequest(
    record: IdempotencyRecord,
    params: {
      userId: string;
      planApprovalStatus: PlanApprovalStatus;
    },
  ): Promise<unknown> {
    const executionId = record.getExecutionId();
    const execution = await this.executions.findByExecutionId(executionId);

    if (!execution) {
      throw new AppError(
        `Linked research execution "${executionId}" was not found.`,
        404,
      );
    }

    if (execution.status === "completed") {
      const assistantMessage =
        await this.messages.findAssistantResponseByExecutionId(
          execution.executionId,
        );

      return {
        accepted: true,
        status: "completed",
        planApprovalStatus:
          execution.input?.planApprovalStatus ?? params.planApprovalStatus,
        sessionId: execution.sessionId.toString(),
        executionId: execution.executionId,
        requestId: execution.requestId,
        ...(execution.planVersionId
          ? { planVersionId: execution.planVersionId.toString() }
          : {}),
        ...(assistantMessage
          ? { answer: assistantMessage.getContent() }
          : {}),
      };
    }

    if (execution.status === "failed") {
      try {
        const retryResult = await this.retryExecution(
          params.userId,
          execution.executionId,
        );
        const updatedExecution =
          await this.executions.findByExecutionId(
            execution.executionId,
          );

        return {
          accepted: true,
          status: updatedExecution?.status ?? retryResult.status,
          planApprovalStatus:
            updatedExecution?.input?.planApprovalStatus ??
            params.planApprovalStatus,
          sessionId: execution.sessionId.toString(),
          executionId: execution.executionId,
          requestId: execution.requestId,
        };
      } catch (error: unknown) {
        // Another concurrent instance may have already retried this failed execution via prepareRetry CAS.
        const latestExecution =
          await this.executions.findByExecutionId(
            execution.executionId,
          );

        if (
          latestExecution &&
          (latestExecution.status === "pending" ||
            latestExecution.status === "processing" ||
            latestExecution.status === "completed")
        ) {
          return {
            accepted: true,
            status: latestExecution.status,
            planApprovalStatus:
              latestExecution.input?.planApprovalStatus ??
              params.planApprovalStatus,
            sessionId: latestExecution.sessionId.toString(),
            executionId: latestExecution.executionId,
            requestId: latestExecution.requestId,
          };
        }

        throw error;
      }
    }

    return {
      accepted: true,
      status: execution.status,
      planApprovalStatus:
        execution.input?.planApprovalStatus ?? params.planApprovalStatus,
      sessionId: execution.sessionId.toString(),
      executionId: execution.executionId,
      requestId: execution.requestId,
    };
  }

  private async executeInWorkerWorkflow(params: {
    userId: string;
    cleanQuery: string | undefined;
    cleanPastedText: string | undefined;
    pastedTextSizeBytes: number;
    document: ResearchDocumentFile | undefined;
    conversationHistory: ChatMessage[];
    planApprovalStatus: PlanApprovalStatus;
    userPlanEdits: string | undefined;
    options: ProcessResearchQueryOptions;
  }): Promise<unknown> {
    const {
      userId,
      cleanQuery,
      cleanPastedText,
      pastedTextSizeBytes,
      document,
      conversationHistory,
      planApprovalStatus,
      userPlanEdits,
      options,
    } = params;

    const isApprovalAction =
      options.action === "approve_plan" || options.action === "edit_plan";

    const userMessageContent =
      options.action === "approve_plan"
        ? undefined
        : options.action === "edit_plan"
          ? userPlanEdits
          : cleanQuery ||
            cleanPastedText ||
            (document ? `Uploaded document: ${document.originalname}` : undefined);

    const session = await this.sessionService.resolveSession({
      userId,
      userMessageContent,
      cleanQuery,
      cleanPastedText,
      document,
      isApprovalAction,
      options,
      existingRequestExecution: null,
    });

    const execution = options.executionId
      ? await this.executions.findByExecutionId(options.executionId)
      : null;

    if (!execution) {
      throw new AppError(
        `Research execution "${options.executionId ?? ""}" was not found.`,
        404,
      );
    }

    if (execution.sessionId.toString() !== session.getId().toString()) {
      throw new AppError(
        "Research execution does not belong to this session.",
        409,
      );
    }

    let executionResearchPlan = options.researchPlan || [];

    if (
      options.action === "approve_plan" ||
      options.planApprovalStatus === "approved"
    ) {
      await this.planService.approvePendingPlan(session, userId);

      const activePlanVersionId = session.getActivePlanVersionId();
      if (!activePlanVersionId) {
        throw new AppError("Approved research plan could not be loaded.", 409);
      }

      const activePlanVersion = await this.plans.findById(activePlanVersionId);

      if (!activePlanVersion) {
        throw new AppError("Approved research plan was not found.", 404);
      }

      if (execution.planVersionId?.toString() !== activePlanVersionId) {
        await this.executions.setPlanVersion(
          execution.executionId,
          activePlanVersionId,
        );
      }

      executionResearchPlan = activePlanVersion.getSteps().map((step) => ({
        id: step.stepId,
        title: step.title,
        description: step.description,
        dependsOn: step.dependsOn ?? [],
        status: "pending",
      }));
    } else if (
      options.action === "edit_plan" &&
      executionResearchPlan.length === 0 &&
      session.getPendingPlanVersionId()
    ) {
      const pendingPlan = await this.plans.findById(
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

    return this.workerService.execute({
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
      executeInWorker: true,
    });
  }
}

export const researchQueryService = new ResearchQueryService();
