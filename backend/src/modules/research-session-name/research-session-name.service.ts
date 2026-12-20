import { AppError } from "../../Error/appError";
import { measurePerformance } from "../../utils/performance-monitor";
import { llmProvider, type LlmPort } from "../research-query/llm";
import { RESEARCH_SESSION_NAME_SYSTEM_PROMPT } from "./system-prompt";
import {
  outboxEventRepo,
  researchSessionRepo,
  runInTransaction,
  userRepo,
} from "../../database";
import type { TransactionRunner } from "../../entities/common/persistence";
import { createSessionNamingRequestedOutboxEvent } from "../../entities/outbox/outboxEvent";
import type { IOutboxEventRepository } from "../../entities/outbox/outboxEventRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import type { UserRepository } from "../../entities/user/userRepo";
import {
  sessionNamingQueue,
  type SessionNamingQueuePort,
} from "../../queues";

const STALE_PROCESSING_MS = 3 * 60 * 1000;

export interface ResearchSessionNameDeps {
  isValidSessionId: IResearchSessionRepository["isValidId"];
  findUserById: UserRepository["findUserById"];
  findSessionById: IResearchSessionRepository["findById"];
  setGeneratedNameStatus: IResearchSessionRepository["setGeneratedNameStatus"];
  saveGeneratedName: IResearchSessionRepository["saveGeneratedName"];
  namingQueue: Pick<SessionNamingQueuePort, "isJobInFlight">;
  outboxEvents: Pick<IOutboxEventRepository, "insertEvents">;
  runTransaction: TransactionRunner;
  llm: LlmPort;
}

export class ResearchSessionNameService {
  private readonly deps: ResearchSessionNameDeps;

  constructor(deps: Partial<ResearchSessionNameDeps> = {}) {
    this.deps = {
      isValidSessionId:
        deps.isValidSessionId ??
        researchSessionRepo.isValidId.bind(researchSessionRepo),
      findUserById:
        deps.findUserById ??
        userRepo.findUserById.bind(userRepo),
      findSessionById:
        deps.findSessionById ??
        researchSessionRepo.findById.bind(researchSessionRepo),
      setGeneratedNameStatus:
        deps.setGeneratedNameStatus ??
        researchSessionRepo.setGeneratedNameStatus.bind(
          researchSessionRepo,
        ),
      saveGeneratedName:
        deps.saveGeneratedName ??
        researchSessionRepo.saveGeneratedName.bind(
          researchSessionRepo,
        ),
      namingQueue: deps.namingQueue ?? sessionNamingQueue,
      outboxEvents: deps.outboxEvents ?? outboxEventRepo,
      runTransaction: deps.runTransaction ?? runInTransaction,
      // Inject LlmPort so session naming works with any LLM adapter.
      llm: deps.llm ?? llmProvider,
    };
  }

  public async enqueueName(
    userId: string,
    sessionId: string,
  ): Promise<{ status: "pending" | "processing" | "completed"; generatedName?: string }> {
    if (!this.deps.isValidSessionId(sessionId)) {
      throw new AppError("A valid research session ID is required.", 400);
    }

    // Verify that the requesting user exists.
    const user = await this.deps.findUserById(userId);
    if (!user) {
      throw new AppError("User not found", 404);
    }

    // Fetch the session and verify that it belongs to the requesting user.
    const session = await this.deps.findSessionById(sessionId);
    if (!session || session.getUserId().toString() !== userId) {
      throw new AppError("Research session not found", 404);
    }

    // Return the existing name if it has already been generated.
    if (session.getGeneratedName()) {
      return {
        status: "completed",
        generatedName: session.getGeneratedName() ?? undefined,
      };
    }

    // Only skip re-queueing if the queue port reports an in-flight job and it isn't stale.
    if (session.getGeneratedNameStatus() === "processing") {
      const inFlight = await this.deps.namingQueue.isJobInFlight(sessionId);
      const elapsedMs = Date.now() - session.getUpdatedAt().getTime();
      if (inFlight && elapsedMs < STALE_PROCESSING_MS) {
        return { status: "processing" };
      }
    }

    // Atomically mark naming pending and record the outbox event in one transaction.
    await this.deps.runTransaction(async (dbSession) => {
      const statusUpdated = await this.deps.setGeneratedNameStatus(
        sessionId,
        "pending",
        null,
        dbSession,
      );
      if (!statusUpdated) {
        throw new AppError("Research session not found", 404);
      }

      await this.deps.outboxEvents.insertEvents(
        [createSessionNamingRequestedOutboxEvent({ sessionId, userId })],
        dbSession,
      );
    });

    // Return immediately without waiting for the LLM to generate the name.
    return { status: "pending" };
  }

  public async generateNameForWorker(
    userId: string,
    sessionId: string,
  ): Promise<string> {
    // Verify that the user exists before generating the session name.
    const user = await this.deps.findUserById(userId);
    if (!user) {
      throw new AppError("User not found", 404);
    }

    // Fetch the session and verify ownership before accessing its query.
    const session = await this.deps.findSessionById(sessionId);
    if (!session || session.getUserId().toString() !== userId) {
      throw new AppError("Research session not found", 404);
    }

    // Generate a meaningful session name using the injected LLM port and measure LLM latency.
    const response = await measurePerformance(
      "SessionNamingLLM",
      `session:${sessionId}`,
      () =>
        this.deps.llm.generateResponse(
          [
            { role: "system", content: RESEARCH_SESSION_NAME_SYSTEM_PROMPT },
            { role: "user", content: session.getInitialQuery() },
          ],
          { temperature: 0.2, maxOutputTokens: 64 },
        ),
    );

    // Clean the LLM response by removing quotes and extra whitespace.
    const generatedName = response
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .replace(/\s+/g, " ")
      .slice(0, 80)
      .trim();

    // Reject the response if the LLM generates an empty name.
    if (!generatedName) {
      throw new AppError("The generated research session name was empty.", 502);
    }

    // Save the generated name in MongoDB.
    const saved = await this.deps.saveGeneratedName(sessionId, generatedName);

    // Handle cases where the processing lease was lost before saving.
    if (!saved) {
      // Check whether another worker has already saved the generated name.
      const current = await this.deps.findSessionById(sessionId);
      if (current?.getGeneratedName()) {
        return current.getGeneratedName()!;
      }

      throw new AppError(
        "Session name could not be saved because its processing lease was lost.",
        409,
      );
    }

    // Return the successfully generated and saved session name.
    return generatedName;
  }
}

// Export a single service instance for use across the application.
export const researchSessionNameService = new ResearchSessionNameService();
