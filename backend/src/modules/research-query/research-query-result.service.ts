
import { researchMessageRepository } from "../../database/mongo/research-message/researchMessageModelRepo";
import { researchSessionRepository } from "../../database/mongo/research-session/researchSessionModelRepo";
import { researchExecutionRepository } from "../../database/mongo/research-execution/researchExecutionModelRepo";
import { runInTransaction } from "../../database/mongo/transaction";
import type { ResearchSession } from "../../entities/research-session/researchSession";

class ResearchQueryResultService {
  public async persistAssistantResponse(
    session: ResearchSession,
    userId: string,
    answer: string,
    executionId: string,
  ): Promise<void> {
    const sessionId = session.getId().toString();

    // Keep message creation and execution completion atomic.
    await runInTransaction(async (dbSession) => {
      // Check whether a response already exists to prevent duplicate messages.
      const existingAnswer =
        await researchMessageRepository.findAssistantResponseByExecutionId(
          executionId,
          dbSession,
        );

      if (!existingAnswer) {
        // Save the assistant's final response in the conversation history.
        await researchMessageRepository.createMessage(
          {
            sessionId,
            userId,
            sequence: await researchMessageRepository.getNextSequence(
              sessionId,
              dbSession,
            ),
            role: "assistant",
            content: answer,
            executionId,
          },
          dbSession,
        );

        // Increment the message count only when a new message is created.
        session.incrementMessageCount();
      }

      // Mark the research session as completed.
      session.completeSession();
      await researchSessionRepository.updateSession(session, dbSession);

      // Mark the corresponding research execution as completed.
      await researchExecutionRepository.setExecutionStatus(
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
