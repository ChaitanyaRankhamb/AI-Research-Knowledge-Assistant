import {
  researchMessageRepo,
  researchSessionRepo,
  runInTransaction,
} from "../../database";
import type {
  TransactionRunner,
  TransactionSession,
} from "../../entities/common/persistence";
import type { IResearchMessageRepository } from "../../entities/research-message/researchMessageRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import type { ResearchExecution } from "../../entities/research-execution/researchExecution";
import type { ResearchSession } from "../../entities/research-session/researchSession";
import type { ResearchDocumentFile } from "./research-query.ports";
import { AppError } from "../../Error/appError";

export interface ResolveResearchSessionOptions {
  action?: "generate_plan" | "edit_plan" | "approve_plan" | "auto";
  sessionId?: string;
  executionId?: string;
  executeInWorker?: boolean;
}

export type ResearchQuerySessionRepo = Pick<
  IResearchSessionRepository,
  "findById" | "createSession" | "updateSession"
>;

export type ResearchQueryMessageRepo = Pick<
  IResearchMessageRepository,
  "findUserMessageByExecutionId" | "createMessage" | "getNextSequence"
>;

export class ResearchQuerySessionService {
  private readonly sessions: ResearchQuerySessionRepo;
  private readonly messages: ResearchQueryMessageRepo;
  private readonly runTransaction: TransactionRunner;

  constructor(
    deps: {
      sessions?: ResearchQuerySessionRepo;
      messages?: ResearchQueryMessageRepo;
      runTransaction?: TransactionRunner;
    } = {},
  ) {
    this.sessions = deps.sessions ?? researchSessionRepo;
    this.messages = deps.messages ?? researchMessageRepo;
    this.runTransaction = deps.runTransaction ?? runInTransaction;
  }

  public async resolveSession(params: {
    userId: string;
    userMessageContent: string | undefined;
    cleanQuery: string | undefined;
    cleanPastedText: string | undefined;
    document: ResearchDocumentFile | undefined;
    isApprovalAction: boolean;
    options: ResolveResearchSessionOptions | undefined;
    existingRequestExecution: ResearchExecution | null;
    dbSession?: TransactionSession;
  }): Promise<ResearchSession> {
    const {
      userId,
      userMessageContent,
      cleanQuery,
      cleanPastedText,
      document,
      isApprovalAction,
      options,
      existingRequestExecution,
      dbSession: outerDbSession,
    } = params;

    const withSession = <T>(
      work: (session: TransactionSession) => Promise<T>,
    ): Promise<T> =>
      outerDbSession ? work(outerDbSession) : this.runTransaction(work);

    // Resolve the session ID from the request or existing execution.
    const existingSessionId =
      options?.sessionId ?? existingRequestExecution?.sessionId.toString();

    // Background jobs must always have an existing session to operate on.
    if (options?.executeInWorker && !options.sessionId) {
      throw new AppError(
        "A session ID is required to process a research job.",
        500,
      );
    }

    // Reuse the existing session when processing an existing execution.
    if (
      existingSessionId &&
      (options?.executeInWorker || existingRequestExecution)
    ) {
      const existingSession = await this.sessions.findById(
        existingSessionId,
        outerDbSession,
      );

      // Ensure the session exists and belongs to the requesting user.
      if (
        !existingSession ||
        existingSession.getUserId().toString() !== userId
      ) {
        throw new AppError("Research session not found", 404);
      }

      return existingSession;
    }

    // Handle requests that explicitly target an existing session.
    if (options?.sessionId) {
      const existingSession = await this.sessions.findById(
        options.sessionId,
        outerDbSession,
      );

      // Prevent users from accessing sessions they do not own.
      if (
        !existingSession ||
        existingSession.getUserId().toString() !== userId
      ) {
        throw new AppError("Research session not found", 404);
      }

      // Persist the new user message only for a new request.
      if (userMessageContent && !existingRequestExecution) {
        const sessionId = existingSession.getId().toString();

        // Atomically save the message and update the session metadata.
        await withSession(async (dbSession) => {
          const duplicateMessage = options.executionId
            ? await this.messages.findUserMessageByExecutionId(
                sessionId,
                options.executionId,
                dbSession,
              )
            : null;

          if (!duplicateMessage) {
            await this.messages.createMessage(
              {
                sessionId,
                userId,
                sequence: await this.messages.getNextSequence(
                  sessionId,
                  dbSession,
                ),
                role: "user",
                content: userMessageContent,
                executionId: options.executionId,
              },
              dbSession,
            );

            existingSession.incrementMessageCount();
          }

          // Update the session status when planning or editing a plan.
          if (!isApprovalAction || options.action === "edit_plan") {
            existingSession.updateStatus("planning");
          }

          await this.sessions.updateSession(
            existingSession,
            dbSession,
          );
        });
      }

      return existingSession;
    }

    // Editing or approving a plan requires an existing session.
    if (isApprovalAction) {
      throw new AppError(
        "A session ID is required to edit or approve a research plan.",
        400,
      );
    }

    // Generate the initial session message from the available input.
    const initialMessage =
      cleanQuery ||
      cleanPastedText ||
      (document ? `Uploaded document: ${document.originalname}` : "");

    // Use the initial message to generate a readable session title.
    const title = initialMessage.slice(0, 80) || "Research session";

    // Atomically create the session and its initial user message.
    return withSession(async (dbSession) => {
      const newSession = await this.sessions.createSession(
        {
          userId,
          title,
          initialQuery: initialMessage || title,
          generatedNameStatus: "pending",
        },
        dbSession,
      );

      // Save the initial user message if one was provided.
      if (userMessageContent) {
        const sessionId = newSession.getId().toString();

        await this.messages.createMessage(
          {
            sessionId,
            userId,
            sequence: await this.messages.getNextSequence(
              sessionId,
              dbSession,
            ),
            role: "user",
            content: userMessageContent,
            executionId: options?.executionId,
          },
          dbSession,
        );

        // Update the message count and mark the session as planning.
        newSession.incrementMessageCount();
        newSession.updateStatus("planning");

        await this.sessions.updateSession(newSession, dbSession);
      }

      return newSession;
    });
  }
}

export const researchQuerySessionService =
  new ResearchQuerySessionService();
