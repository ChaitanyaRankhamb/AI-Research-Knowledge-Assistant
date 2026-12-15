import type { z } from "zod";

/**
 * Provider-neutral message role accepted by LlmPort.
 */
export type LlmMessageRole = "system" | "user" | "assistant";

/**
 * Provider-neutral chat message DTO decoupled from LangChain message classes.
 */
export interface LlmMessage {
  role: LlmMessageRole;
  content: string;
}

/**
 * Provider-neutral generation configuration passed to any LLM adapter.
 */
export interface LlmConfig {
  modelName?: string;
  temperature?: number;
  maxOutputTokens?: number;
  maxRetries?: number;
  streaming?: boolean;
  streamUsage?: boolean;
}

/**
 * Supported prompt input types accepted by LlmPort methods.
 */
export type LlmInput = string | LlmMessage[];

/**
 * Port interface decoupling workflows and services from concrete LLM SDKs.
 */
export interface LlmPort {
  /** Human-readable provider identifier used in logs and error reports. */
  readonly providerName: string;

  /** Generates a plain text completion from a prompt or message history. */
  generateResponse(
    input: LlmInput,
    config?: Partial<LlmConfig>,
  ): Promise<string>;

  /** Generates a validated structured object conforming to the given Zod schema. */
  generateStructured<T extends z.ZodTypeAny>(
    input: LlmInput,
    schema: T,
    config?: Partial<LlmConfig>,
  ): Promise<z.infer<T>>;

  /** Streams response text chunks for real-time output. */
  streamResponse(
    input: LlmInput,
    config?: Partial<LlmConfig>,
  ): AsyncIterable<string>;
}
