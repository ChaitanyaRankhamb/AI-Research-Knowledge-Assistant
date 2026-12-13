import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { AppError } from "../../Error/appError";
import { llmProvider, type LlmPort } from "../research-query/llm";
import { RESEARCH_SESSION_NAME_SYSTEM_PROMPT } from "./system-prompt";
import { researchSessionRepo, userRepo } from "../../database";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import type { UserRepository } from "../../entities/user/userRepo";
import {
  enqueueSessionNaming,
  getSessionNamingJobState,
} from "../../queues/session-naming.queue";

const STALE_PROCESSING_MS = 3 * 60 * 1000;
const IN_FLIGHT_JOB_STATES = new Set([
  "active",
  "waiting",
  "delayed",
  "prioritized",
  "waiting-children",
]);

export interface ResearchSessionNameDeps {
  isValidSessionId: IResearchSessionRepository["isValidId"];
  findUserById: UserRepository["findUserById"];
  findSessionById: IResearchSessionRepository["findById"];
  setGeneratedNameStatus: IResearchSessionRepository["setGeneratedNameStatus"];
  saveGeneratedName: IResearchSessionRepository["saveGeneratedName"];
  enqueueSessionNaming: typeof enqueueSessionNaming;
  getSessionNamingJobState: typeof getSessionNamingJobState;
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
      enqueueSessionNaming: deps.enqueueSessionNaming ?? enqueueSessionNaming,
      getSessionNamingJobState:
        deps.getSessionNamingJobState ?? getSessionNamingJobState,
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

    // Only skip re-queueing if BullMQ actually has an active/waiting job and it isn't stale.
    if (session.getGeneratedNameStatus() === "processing") {
      const jobState = await this.deps.getSessionNamingJobState(sessionId);
      const elapsedMs = Date.now() - session.getUpdatedAt().getTime();
      if (
        jobState &&
        IN_FLIGHT_JOB_STATES.has(jobState) &&
        elapsedMs < STALE_PROCESSING_MS
      ) {
        return { status: "processing" };
      }
    }

    // Mark the name-generation request as pending before adding it to the queue.
    const statusUpdated = await this.deps.setGeneratedNameStatus(
      sessionId,
      "pending",
    );
    if (!statusUpdated) {
      throw new AppError("Research session not found", 404);
    }

    try {
      // Add the session-naming job for background processing by BullMQ.
      await this.deps.enqueueSessionNaming({ sessionId, userId });
    } catch (error: unknown) {
      // Mark the request as failed if the job could not be added to Redis.
      await this.deps.setGeneratedNameStatus(
        sessionId,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }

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

    // Generate a meaningful session name using the injected LLM port.
    const response = await this.deps.llm.generateResponse(
      [
        new SystemMessage(RESEARCH_SESSION_NAME_SYSTEM_PROMPT),
        new HumanMessage(session.getInitialQuery()),
      ],
      { temperature: 0.2, maxOutputTokens: 64 },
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
