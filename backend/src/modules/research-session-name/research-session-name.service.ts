import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { Types } from "mongoose";
import { AppError } from "../../Error/appError";
import { llmService } from "../research-query/llm/llm.service";
import { RESEARCH_SESSION_NAME_SYSTEM_PROMPT } from "./system-prompt";
import { userRepository } from "../../database/mongo/user/userModelRepo";
import { researchSessionRepository } from "../../database/mongo/research-session/researchSessionModelRepo";
import { enqueueSessionNaming } from "../../queues/session-naming.queue";

class ResearchSessionNameService {
  public async enqueueName(
    userId: string,
    sessionId: string,
  ): Promise<{ status: "pending" | "processing" | "completed"; generatedName?: string }> {
    if (!Types.ObjectId.isValid(sessionId)) {
      throw new AppError("A valid research session ID is required.", 400);
    }

    // Verify that the requesting user exists.
    const user = await userRepository.findUserById(userId);
    if (!user) {
      throw new AppError("User not found", 404);
    }

    // Fetch the session and verify that it belongs to the requesting user.
    const session = await researchSessionRepository.findById(sessionId);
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

    // Avoid enqueueing another job while name generation is in progress.
    if (session.getGeneratedNameStatus() === "processing") {
      return { status: "processing" };
    }

    // Mark the name-generation request as pending before adding it to the queue.
    const statusUpdated = await researchSessionRepository.setGeneratedNameStatus(
      sessionId,
      "pending",
    );
    if (!statusUpdated) {
      throw new AppError("Research session not found", 404);
    }

    try {
      // Add the session-naming job for background processing by BullMQ.
      await enqueueSessionNaming({ sessionId, userId });
    } catch (error: unknown) {
      // Mark the request as failed if the job could not be added to Redis.
      await researchSessionRepository.setGeneratedNameStatus(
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
    const user = await userRepository.findUserById(userId);
    if (!user) {
      throw new AppError("User not found", 404);
    }

    // Fetch the session and verify ownership before accessing its query.
    const session = await researchSessionRepository.findById(sessionId);
    if (!session || session.getUserId().toString() !== userId) {
      throw new AppError("Research session not found", 404);
    }

    // Generate a meaningful session name using the LLM and system prompt.
    const response = await llmService.generateResponse(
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
    const saved = await researchSessionRepository.saveGeneratedName(
      sessionId,
      generatedName,
    );

    // Handle cases where the processing lease was lost before saving.
    if (!saved) {
      // Check whether another worker has already saved the generated name.
      const current = await researchSessionRepository.findById(sessionId);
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
