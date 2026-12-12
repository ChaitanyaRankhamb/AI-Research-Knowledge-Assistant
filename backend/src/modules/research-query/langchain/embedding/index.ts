import { geminiEmbeddingAdapter } from "./gemini-embedding.adapter";
import type { EmbeddingPort } from "./embedding.port";

export {
  GeminiEmbeddingAdapter,
  geminiEmbeddingAdapter,
} from "./gemini-embedding.adapter";
export type {
  EmbeddedDocumentChunk,
  EmbeddingConfig,
  EmbeddingPort,
} from "./embedding.port";

// Default embedding provider bound at the module boundary (swappable per environment).
export const embeddingProvider: EmbeddingPort = geminiEmbeddingAdapter;
