import {
  idempotencyRecordRepo,
  outboxEventRepo,
  researchExecutionRepo,
  researchMessageRepo,
  researchPlanVersionRepo,
  researchSessionRepo,
  runInTransaction,
} from "../../database";
import type { TransactionRunner } from "../../entities/common/persistence";
import type { IIdempotencyRecordRepository } from "../../entities/idempotency-records/idempotencyRecordRepo";
import type { IOutboxEventRepository } from "../../entities/outbox/outboxEventRepo";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";
import type { IResearchMessageRepository } from "../../entities/research-message/researchMessageRepo";
import type { IResearchPlanVersionRepository } from "../../entities/research-plan/researchPlanRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import {
  sessionNamingQueue,
  type SessionNamingQueuePort,
} from "../../queues";
import { AppError } from "../../Error/appError";

export interface ResearchSessionServiceDeps {
  sessions: IResearchSessionRepository;
  messages: Pick<
    IResearchMessageRepository,
    "findBySessionId" | "deleteBySessionId"
  >;
  plans: Pick<
    IResearchPlanVersionRepository,
    "findAllBySessionId" | "deleteBySessionId"
  >;
  executions: Pick<
    IResearchExecutionRepository,
    "findExecutionIdsBySessionId" | "deleteBySessionId"
  >;
  idempotencyRecords: Pick<
    IIdempotencyRecordRepository,
    "deleteBySessionOrExecutions"
  >;
  outboxEvents: Pick<
    IOutboxEventRepository,
    "deleteUnpublishedByAggregateIds"
  >;
  runTransaction: TransactionRunner;
  namingQueue: Pick<SessionNamingQueuePort, "removeJob">;
  removeNamingJob?: (sessionId: string) => Promise<boolean>;
}

export class ResearchSessionService {
  private readonly sessions: IResearchSessionRepository;
  private readonly messages: ResearchSessionServiceDeps["messages"];
  private readonly plans: ResearchSessionServiceDeps["plans"];
  private readonly executions: ResearchSessionServiceDeps["executions"];
  private readonly idempotencyRecords: ResearchSessionServiceDeps["idempotencyRecords"];
  private readonly outboxEvents: ResearchSessionServiceDeps["outboxEvents"];
  private readonly runTransaction: ResearchSessionServiceDeps["runTransaction"];
  private readonly removeNamingJob: (sessionId: string) => Promise<boolean>;

  constructor(deps: Partial<ResearchSessionServiceDeps> = {}) {
    this.sessions = deps.sessions ?? researchSessionRepo;
    this.messages = deps.messages ?? researchMessageRepo;
    this.plans = deps.plans ?? researchPlanVersionRepo;
    this.executions = deps.executions ?? researchExecutionRepo;
    this.idempotencyRecords = deps.idempotencyRecords ?? idempotencyRecordRepo;
    this.outboxEvents = deps.outboxEvents ?? outboxEventRepo;
    this.runTransaction = deps.runTransaction ?? runInTransaction;
    const namingQueue = deps.namingQueue ?? sessionNamingQueue;
    this.removeNamingJob =
      deps.removeNamingJob ??
      ((sessionId: string) => namingQueue.removeJob(sessionId));
  }

  public async listSessions(
    userId: string,
    options: { page: number; limit: number; search?: string },
  ) {
    const result = await this.sessions.findByUserId(
      userId,
      options.search ? { search: options.search } : undefined,
      { page: options.page, limit: options.limit, sortOrder: "desc" },
    );

    return {
      sessions: result.sessions.map((session) => ({
        id: session.getId().toString(),
        title: session.getTitle(),
        displayName: session.getDisplayName(),
        generatedNameStatus: session.getGeneratedNameStatus(),
        generatedNameError: session.getGeneratedNameError(),
        status: session.getStatus(),
        messageCount: session.getMessageCount(),
        createdAt: session.getCreatedAt(),
        updatedAt: session.getUpdatedAt(),
      })),
      total: result.total,
      page: options.page,
      limit: options.limit,
    };
  }

  public async getSession(userId: string, sessionId: string) {
    const session = await this.getOwnedSession(userId, sessionId);
    
    // Fetch messages and plans concurrently
    const [messages, plans] = await Promise.all([
      this.messages.findBySessionId(sessionId),
      this.plans.findAllBySessionId(sessionId),
    ]);

    return {
      session: {
        id: session.getId().toString(),
        title: session.getTitle(),
        displayName: session.getDisplayName(),
        generatedNameStatus: session.getGeneratedNameStatus(),
        generatedNameError: session.getGeneratedNameError(),
        status: session.getStatus(),
        messageCount: session.getMessageCount(),
        createdAt: session.getCreatedAt(),
        updatedAt: session.getUpdatedAt(),
      },
      messages: messages.map((message) => ({
        id: message.getId().toString(),
        sequence: message.getSequence(),
        role: message.getRole(),
        content: message.getContent(),
        executionId: message.getExecutionId() ?? null,
        planVersionId: message.planVersionId ?? null,
        sources: message.getSources(),
        createdAt: message.getCreatedAt(),
      })),
      plans: plans.map((plan) => ({
        id: plan.getId().toString(),
        version: plan.getVersion(),
        status: plan.getStatus(),
        createdAt: plan.getCreatedAt(),
        approvedAt: plan.getApprovedAt() ?? null,
        plan: {
          title: plan.getPlan().title,
          objective: plan.getPlan().objective,
          steps: plan.getSteps().map((step) => ({
            id: step.stepId,
            title: step.title,
            description: step.description,
          })),
        },
      })),
    };
  }

  public async renameSession(
    userId: string,
    sessionId: string,
    title: string,
  ) {
    const session = await this.getOwnedSession(userId, sessionId);
    session.updateTitle(title);
    const updatedSession = await this.sessions.updateSession(session);

    return {
      id: updatedSession.getId().toString(),
      title: updatedSession.getTitle(),
      displayName: updatedSession.getDisplayName(),
      generatedNameStatus: updatedSession.getGeneratedNameStatus(),
      generatedNameError: updatedSession.getGeneratedNameError(),
      status: updatedSession.getStatus(),
      messageCount: updatedSession.getMessageCount(),
      createdAt: updatedSession.getCreatedAt(),
      updatedAt: updatedSession.getUpdatedAt(),
    };
  }

  public async deleteSession(userId: string, sessionId: string): Promise<void> {
    await this.getOwnedSession(userId, sessionId);

    await this.runTransaction(async (dbSession) => {
      const executionIds = await this.executions.findExecutionIdsBySessionId(
        sessionId,
        dbSession,
      );
      await this.messages.deleteBySessionId(sessionId, dbSession);
      await this.plans.deleteBySessionId(sessionId, dbSession);
      await this.executions.deleteBySessionId(sessionId, dbSession);
      await this.idempotencyRecords.deleteBySessionOrExecutions(
        sessionId,
        executionIds,
        dbSession,
      );
      await this.outboxEvents.deleteUnpublishedByAggregateIds(
        [sessionId, ...executionIds],
        dbSession,
      );

      const deleted = await this.sessions.deleteSession(sessionId, dbSession);
      if (!deleted) {
        throw new AppError("Research session not found", 404);
      }
    });

    try {
      const removed = await this.removeNamingJob(sessionId);
      if (!removed) {
        console.warn(
          `[ResearchSessionService] Naming job for deleted session "${sessionId}" is already active.`,
        );
      }
    } catch (error: unknown) {
      console.error(
        `[ResearchSessionService] Failed to remove naming job for deleted session "${sessionId}":`,
        error,
      );
    }
  }

  private async getOwnedSession(userId: string, sessionId: string) {
    const session = await this.sessions.findById(sessionId);
    if (!session || session.getUserId().toString() !== userId) {
      throw new AppError("Research session not found", 404);
    }
    return session;
  }
}

export const researchSessionService = new ResearchSessionService();
