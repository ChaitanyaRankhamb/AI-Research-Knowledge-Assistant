import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import dotenv from "dotenv";
import type { EmbeddingConfig, EmbeddingPort } from "./embedding.port";

dotenv.config();

/**
 * Google Gemini adapter implementing EmbeddingPort.
 * Encapsulates GoogleGenerativeAIEmbeddings instantiation, batch throttling,
 * and transient retries so callers stay agnostic to Gemini rate limits.
 */
export class GeminiEmbeddingAdapter implements EmbeddingPort {
  public readonly providerName = "GoogleGemini";
  public readonly dimensions: number;

  private static readonly DEFAULT_MODEL_NAME =
    process.env.GOOGLE_GEMINI_EMBEDDING_MODEL_NAME ||
    process.env.GOOGLE_GEMINI_EMBEDDING_MODEL ||
    "gemini-embedding-001";

  private static readonly DEFAULT_DIMENSIONS =
    Number(process.env.GOOGLE_GEMINI_EMBEDDING_DIMENSIONS) || 3072;

  // Gemini free-tier RPM ceiling requires splitting large batches with a cooldown.
  private static readonly EMBEDDING_BATCH_SIZE = 25;
  private static readonly FREE_TIER_BATCH_DELAY_MS = 20 * 1000;

  constructor(dimensions: number = GeminiEmbeddingAdapter.DEFAULT_DIMENSIONS) {
    this.dimensions = dimensions;
  }

  private getEmbeddingModel(
    config?: Partial<EmbeddingConfig>,
  ): GoogleGenerativeAIEmbeddings {
    const apiKey =
      process.env.GOOGLE_GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.GEMINI_API_KEY;

    if (!apiKey) {
      throw new Error(
        "Google Gemini API key is missing. Please set GOOGLE_GEMINI_API_KEY in your .env file.",
      );
    }

    return new GoogleGenerativeAIEmbeddings({
      apiKey,
      model: config?.modelName || GeminiEmbeddingAdapter.DEFAULT_MODEL_NAME,
    });
  }

  // Embeds a single sub-batch (<= 25 texts) with exponential backoff on transient failures.
  private async embedSubBatchWithRetry(
    texts: string[],
    config?: Partial<EmbeddingConfig>,
  ): Promise<number[][]> {
    const model = this.getEmbeddingModel(config);
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const batchEmbeddings = await model.embedDocuments(texts);

        if (
          !Array.isArray(batchEmbeddings) ||
          batchEmbeddings.length !== texts.length
        ) {
          throw new Error(
            `Embedding count mismatch: expected ${texts.length}, received ${Array.isArray(batchEmbeddings) ? batchEmbeddings.length : 0}.`,
          );
        }

        const expectedDimension =
          config?.dimensions ?? batchEmbeddings[0]?.length;
        const hasInvalidVector = batchEmbeddings.some(
          (vec) =>
            !Array.isArray(vec) ||
            vec.length === 0 ||
            vec.length !== expectedDimension ||
            vec.some((val) => !Number.isFinite(val)),
        );

        if (hasInvalidVector || !expectedDimension) {
          throw new Error(
            "Embedding provider returned empty or dimension-mismatched vectors.",
          );
        }

        return batchEmbeddings;
      } catch (error: unknown) {
        const errorMsg =
          error instanceof Error ? error.message : String(error);
        console.warn(
          `[GeminiEmbeddingAdapter] Batch attempt ${attempt}/${maxAttempts} failed: ${errorMsg}`,
        );

        if (attempt >= maxAttempts) {
          throw new Error(
            `Embedding batch failed after ${maxAttempts} attempts: ${errorMsg}`,
          );
        }

        await new Promise((resolve) => setTimeout(resolve, attempt * 2500));
      }
    }

    throw new Error("Embedding batch exhausted all retry attempts.");
  }

  public async embedBatch(
    texts: string[],
    config?: Partial<EmbeddingConfig>,
  ): Promise<number[][]> {
    if (!texts || texts.length === 0) {
      return [];
    }

    const batchSize = GeminiEmbeddingAdapter.EMBEDDING_BATCH_SIZE;
    if (texts.length <= batchSize) {
      return this.embedSubBatchWithRetry(texts, config);
    }

    // Chunk oversized inputs and throttle between sub-batches for Gemini free-tier RPM.
    const allEmbeddings: number[][] = [];
    const totalBatches = Math.ceil(texts.length / batchSize);

    for (let i = 0; i < texts.length; i += batchSize) {
      const subBatch = texts.slice(i, i + batchSize);
      const batchNum = Math.floor(i / batchSize) + 1;

      console.log(
        `[GeminiEmbeddingAdapter] Embedding batch ${batchNum}/${totalBatches} (${subBatch.length} texts)...`,
      );

      const embeddings = await this.embedSubBatchWithRetry(subBatch, config);
      allEmbeddings.push(...embeddings);

      if (i + batchSize < texts.length) {
        await new Promise((resolve) =>
          setTimeout(resolve, GeminiEmbeddingAdapter.FREE_TIER_BATCH_DELAY_MS),
        );
      }
    }

    return allEmbeddings;
  }

  public async embedQuery(
    query: string,
    config?: Partial<EmbeddingConfig>,
  ): Promise<number[]> {
    const cleanQuery = query?.trim();
    if (!cleanQuery) {
      throw new Error("Cannot generate embedding for an empty query.");
    }

    console.log(
      `[GeminiEmbeddingAdapter] Embedding query: "${cleanQuery}"`,
    );

    const model = this.getEmbeddingModel(config);
    const vector = await model.embedQuery(cleanQuery);

    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      vector.some((val) => !Number.isFinite(val))
    ) {
      throw new Error("Embedding provider returned an invalid query vector.");
    }

    return vector;
  }
}

export const geminiEmbeddingAdapter = new GeminiEmbeddingAdapter();
