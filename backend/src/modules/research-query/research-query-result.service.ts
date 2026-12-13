
import {
  researchExecutionRepo,
  researchMessageRepo,
  researchSessionRepo,
} from "../../database";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";
import type { IResearchMessageRepository } from "../../entities/research-message/researchMessageRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import { runInTransaction } from "../../database/mongo/transaction";
import type { IMessageSource } from "../../entities/research-message/researchMessage";
import type { ResearchSession } from "../../entities/research-session/researchSession";
import type { ResearchStateType } from "./research-state";

const MAX_SOURCE_SNIPPET_LENGTH = 500;

/**
 * Converts LangGraph web search results and document evidence chunks into
 * persistent ResearchMessage sources while preserving 1-based citation IDs.
 */
export function buildMessageSources(
  graphResult: Pick<
    ResearchStateType,
    "searchResults" | "retrievedChunks" | "document"
  >,
): IMessageSource[] {
  const sources: IMessageSource[] = [];

  for (const [idx, src] of (graphResult.searchResults || []).entries()) {
    const url = src.url?.trim();
    if (!url) continue;

    sources.push({
      sourceId: `web-${idx + 1}`,
      title: src.title?.trim() || url,
      url,
      snippet: src.content?.trim().slice(0, MAX_SOURCE_SNIPPET_LENGTH),
      retrievalScore: src.score,
    });
  }

  const docName = graphResult.document?.fileName?.trim();
  const documentId = graphResult.document?.documentId;

  for (const [idx, chunk] of (graphResult.retrievedChunks || []).entries()) {
    const text = chunk?.trim();
    if (!text) continue;

    sources.push({
      sourceId: `evidence-${idx + 1}`,
      title: docName
        ? `${docName} (Evidence #${idx + 1})`
        : `Document Evidence #${idx + 1}`,
      snippet: text.slice(0, MAX_SOURCE_SNIPPET_LENGTH),
      documentId,
      chunkId: `evidence-${idx + 1}`,
    });
  }

  return sources;
}

export type ResearchQueryResultMessageRepo = Pick<
  IResearchMessageRepository,
  "findAssistantResponseByExecutionId" | "createMessage" | "getNextSequence"
>;

export class ResearchQueryResultService {
  private readonly sessions: Pick<IResearchSessionRepository, "updateSession">;
  private readonly executions: Pick<
    IResearchExecutionRepository,
    "setExecutionStatus"
  >;
  private readonly messages: ResearchQueryResultMessageRepo;

  constructor(
    deps: {
      sessions?: Pick<IResearchSessionRepository, "updateSession">;
      executions?: Pick<IResearchExecutionRepository, "setExecutionStatus">;
      messages?: ResearchQueryResultMessageRepo;
    } = {},
  ) {
    this.sessions = deps.sessions ?? researchSessionRepo;
    this.executions = deps.executions ?? researchExecutionRepo;
    this.messages = deps.messages ?? researchMessageRepo;
  }

  public async persistAssistantResponse(
    session: ResearchSession,
    userId: string,
    answer: string,
    executionId: string,
    sources: IMessageSource[] = [],
  ): Promise<void> {
    const sessionId = session.getId().toString();

    // Keep message creation and execution completion atomic.
    await runInTransaction(async (dbSession) => {
      // Check whether a response already exists to prevent duplicate messages.
      const existingAnswer =
        await this.messages.findAssistantResponseByExecutionId(
          executionId,
          dbSession,
        );

      if (!existingAnswer) {
        // Save the assistant's final response in the conversation history.
        await this.messages.createMessage(
          {
            sessionId,
            userId,
            sequence: await this.messages.getNextSequence(
              sessionId,
              dbSession,
            ),
            role: "assistant",
            content: answer,
            sources,
            executionId,
          },
          dbSession,
        );

        // Increment the message count only when a new message is created.
        session.incrementMessageCount();
      }

      // Mark the research session as completed.
      session.completeSession();
      await this.sessions.updateSession(session, dbSession);

      // Mark the corresponding research execution as completed.
      await this.executions.setExecutionStatus(
        executionId,
        "completed",
        null,
        dbSession,
      );
    });
  }
}

export const researchQueryResultService =
  new ResearchQueryResultService();
