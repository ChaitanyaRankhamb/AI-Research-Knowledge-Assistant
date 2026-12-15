import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  SystemMessage,
} from "@langchain/core/messages";
import dotenv from "dotenv";
import type { z } from "zod";
import type { LlmConfig, LlmInput, LlmMessage, LlmPort } from "./llm.port";

dotenv.config();

/**
 * Google Gemini adapter implementing LlmPort.
 * Encapsulates Gemini SDK instantiation, fallback models, and transient retries
 * so callers never depend on ChatGoogleGenerativeAI directly.
 */
export class GeminiLlmAdapter implements LlmPort {
  public readonly providerName = "GoogleGemini";

  private static readonly DEFAULT_MODEL_NAME =
    process.env.GOOGLE_GEMINI_MODEL || "gemini-3.8-flash";

  // Backup models tried automatically when the primary model hits rate limits or empty/malformed responses.
  private static readonly FALLBACK_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-flash-lite-latest",
  ];

  // Low default temperature keeps research synthesis grounded and deterministic.
  private static readonly DEFAULT_TEMPERATURE = 0.2;

  private getModel(config?: Partial<LlmConfig>): ChatGoogleGenerativeAI {
    const apiKey = process.env.GOOGLE_GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error(
        "Google Gemini API key is missing. Please set GOOGLE_GEMINI_API_KEY in your .env file.",
      );
    }

    return new ChatGoogleGenerativeAI({
      apiKey,
      model: config?.modelName || GeminiLlmAdapter.DEFAULT_MODEL_NAME,
      temperature: config?.temperature ?? GeminiLlmAdapter.DEFAULT_TEMPERATURE,
      maxOutputTokens: config?.maxOutputTokens ?? 16384,
      maxRetries: config?.maxRetries ?? 2,
      streaming: config?.streaming ?? false,
      streamUsage: config?.streamUsage ?? false,
    });
  }

  private toLangChainMessage(message: LlmMessage): BaseMessage {
    switch (message.role) {
      case "system":
        return new SystemMessage(message.content);
      case "assistant":
        return new AIMessage(message.content);
      case "user":
      default:
        return new HumanMessage(message.content);
    }
  }

  private toMessages(input: LlmInput): BaseMessage[] {
    if (typeof input === "string") {
      return [new HumanMessage(input)];
    }

    return input.map((message) => this.toLangChainMessage(message));
  }

  private isRecoverableError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    const lower = msg.toLowerCase();
    return (
      msg.includes("429") ||
      lower.includes("quota") ||
      lower.includes("rate limit") ||
      lower.includes("too many requests") ||
      msg.includes("empty response content") ||
      msg.includes("empty structured output") ||
      msg.includes("MALFORMED_FUNCTION_CALL")
    );
  }

  // Runs an LLM call across the primary model and Gemini fallback models on recoverable failures.
  private async executeWithFallback<T>(
    operationLabel: string,
    config: Partial<LlmConfig> | undefined,
    task: (model: ChatGoogleGenerativeAI, modelName: string) => Promise<T>,
  ): Promise<T> {
    const configuredModel =
      config?.modelName || GeminiLlmAdapter.DEFAULT_MODEL_NAME;
    const modelsToAttempt = [
      configuredModel,
      ...GeminiLlmAdapter.FALLBACK_MODELS.filter((m) => m !== configuredModel),
    ];

    let lastError: unknown;

    for (const [index, candidateModel] of modelsToAttempt.entries()) {
      try {
        const model = this.getModel({ ...config, modelName: candidateModel });
        return await task(model, candidateModel);
      } catch (err: unknown) {
        lastError = err;
        const hasBackup = index < modelsToAttempt.length - 1;

        if (this.isRecoverableError(err) && hasBackup) {
          const nextModel = modelsToAttempt[index + 1];
          const preview = (err instanceof Error ? err.message : String(err)).slice(
            0,
            110,
          );
          console.warn(
            `[GeminiLlmAdapter] ${operationLabel} on "${candidateModel}" failed (${preview}...). Switching to "${nextModel}"...`,
          );
          await new Promise((res) => setTimeout(res, 800));
          continue;
        }

        throw err;
      }
    }

    throw lastError;
  }

  // Extracts plain text from string or multi-part LangChain message content.
  private extractTextContent(rawContent: unknown): string {
    if (typeof rawContent === "string") {
      return rawContent;
    }

    if (Array.isArray(rawContent)) {
      return rawContent
        .map((part: unknown) => {
          if (typeof part === "string") return part;
          if (
            typeof part === "object" &&
            part !== null &&
            "text" in part &&
            typeof (part as { text: unknown }).text === "string"
          ) {
            return (part as { text: string }).text;
          }
          return "";
        })
        .join("")
        .trim();
    }

    return String(rawContent ?? "");
  }

  public async generateResponse(
    input: LlmInput,
    config?: Partial<LlmConfig>,
  ): Promise<string> {
    const messages = this.toMessages(input);

    return this.executeWithFallback(
      "Text generation",
      config,
      async (model, modelName) => {
        const response = await model.invoke(messages);
        const content = this.extractTextContent(response.content);

        if (content && content.trim()) {
          return content;
        }

        throw new Error(
          `Model "${modelName}" returned an empty response content.`,
        );
      },
    );
  }

  public async generateStructured<T extends z.ZodTypeAny>(
    input: LlmInput,
    schema: T,
    config?: Partial<LlmConfig>,
  ): Promise<z.infer<T>> {
    const messages = this.toMessages(input);

    return this.executeWithFallback(
      "Structured generation",
      config,
      async (model, modelName) => {
        const structuredModel = model.withStructuredOutput(schema);
        const result = await structuredModel.invoke(messages);

        if (result !== undefined && result !== null) {
          return result as z.infer<T>;
        }

        throw new Error(
          `Model "${modelName}" returned empty structured output.`,
        );
      },
    );
  }

  public async *streamResponse(
    input: LlmInput,
    config?: Partial<LlmConfig>,
  ): AsyncIterable<string> {
    const model = this.getModel({ streaming: true, ...config });
    const stream = await model.stream(this.toMessages(input));

    for await (const chunk of stream) {
      if (typeof chunk.content === "string") {
        yield chunk.content;
      }
    }
  }
}

export const geminiLlmAdapter = new GeminiLlmAdapter();
