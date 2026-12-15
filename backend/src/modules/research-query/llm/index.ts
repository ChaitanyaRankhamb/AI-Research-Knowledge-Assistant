import { geminiLlmAdapter } from "./gemini-llm.adapter";
import type { LlmPort } from "./llm.port";

export { GeminiLlmAdapter, geminiLlmAdapter } from "./gemini-llm.adapter";
export type {
  LlmConfig,
  LlmInput,
  LlmMessage,
  LlmMessageRole,
  LlmPort,
} from "./llm.port";

// Default LLM provider bound at the module boundary (swappable per environment).
export const llmProvider: LlmPort = geminiLlmAdapter;
