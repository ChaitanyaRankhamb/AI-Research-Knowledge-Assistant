
import { QdrantClient } from "@qdrant/js-client-rest";
import dotenv from "dotenv";
import type { TextDocument } from "../document-loader.port";
import {
  embeddingProvider,
  type EmbeddedDocumentChunk,
  type EmbeddingPort,
} from "../embedding";
import type { ChunkMetadata } from "../text-splitter.port";
import type {
  VectorDocumentRecord,
  VectorSearchFilter,
  VectorSearchResult,
} from "./vector-document.model";
import type { VectorStorePort, VectorStoreResult } from "./vector-store.port";

dotenv.config();

// Configuration options for creating the Qdrant adapter.
export interface QdrantVectorStoreOptions {
  embedding?: EmbeddingPort;
  defaultVectorSize?: number;
  client?: QdrantClient;
  collectionName?: string;
}

/**
 * Qdrant adapter implementing VectorStorePort.
 * Encapsulates QdrantClient collection management, upsert, cosine search, and deletion,
 * while receiving EmbeddingPort via constructor injection for query vectorization and sizing.
 */
export class QdrantVectorStoreAdapter implements VectorStorePort {
  // Identifies the vector database provider.
  public readonly providerName = "Qdrant";

  // Stores the dependencies and configuration required to communicate with Qdrant.
  private readonly client: QdrantClient;
  private readonly collectionName: string;
  private readonly embedding: EmbeddingPort;
  private readonly defaultVectorSize: number;
  private isCollectionInitialized = false;

  // Injects dependencies or initializes them using environment configuration.
  constructor(options: QdrantVectorStoreOptions = {}) {
    this.embedding = options.embedding ?? embeddingProvider;
    // Derive vector dimensionality from the injected embedding adapter instead of hardcoding.
    this.defaultVectorSize =
      options.defaultVectorSize ?? this.embedding.dimensions;

    // Use an injected Qdrant client when provided; otherwise create a new one.
    if (options.client) {
      this.client = options.client;
    } else {
      const url = process.env.QDRANT_URL;
      if (!url) {
        throw new Error("QDRANT_URL is not set");
      }

      const apiKey = process.env.QDRANT_API_KEY;
      if (!apiKey) {
        throw new Error("QDRANT_API_KEY is not set");
      }

      this.client = new QdrantClient({
        url,
        apiKey,
        checkCompatibility: false,
      });
    }

    // Get the collection name from options or environment variables.
    const collectionName =
      options.collectionName ?? process.env.QDRANT_COLLECTION_NAME;
    if (!collectionName) {
      throw new Error("QDRANT_COLLECTION_NAME is not set");
    }

    this.collectionName = collectionName;
  }

  // Checks whether the collection exists and creates it when necessary.
  public async ensureCollectionExists(
    vectorSize: number = this.defaultVectorSize,
  ): Promise<void> {
    // Avoid repeated collection checks after successful initialization.
    if (this.isCollectionInitialized) return;

    try {
      const { exists } = await this.client.collectionExists(this.collectionName);

      if (!exists) {
        console.log(
          `[QdrantVectorStoreAdapter] Collection "${this.collectionName}" not found. Creating with dimension ${vectorSize}...`,
        );

        // Create a collection with the required vector dimensions and cosine similarity.
        await this.client.createCollection(this.collectionName, {
          vectors: {
            size: vectorSize,
            distance: "Cosine",
          },
        });

        console.log(
          `[QdrantVectorStoreAdapter] Collection "${this.collectionName}" created successfully.`,
        );
      } else {
        // Recreate collection if it exists without a configured vector schema.
        const info = await this.client.getCollection(this.collectionName);
        const vectorsConfig = info?.config?.params?.vectors;

        if (!vectorsConfig || Object.keys(vectorsConfig).length === 0) {
          console.warn(
            `[QdrantVectorStoreAdapter] Collection "${this.collectionName}" has empty vector configuration. Recreating with dimension ${vectorSize}...`,
          );

          // Recreate the collection with the required vector configuration.
          await this.client.recreateCollection(this.collectionName, {
            vectors: {
              size: vectorSize,
              distance: "Cosine",
            },
          });
        }
      }

      // Mark the collection as initialized after successful verification.
      this.isCollectionInitialized = true;
    } catch (error) {
      console.error(
        `[QdrantVectorStoreAdapter] Failed to verify or create collection "${this.collectionName}":`,
        error,
      );
      throw error;
    }
  }

  // Stores embedded chunks belonging to a particular document.
  public async storeChunks(
    documentId: string,
    embeddedChunks: EmbeddedDocumentChunk[],
  ): Promise<VectorStoreResult> {
    // Skip storage when no chunks are provided.
    if (!embeddedChunks || embeddedChunks.length === 0) {
      console.warn(
        `[QdrantVectorStoreAdapter] No chunks provided to store for documentId: "${documentId}".`,
      );
      return {
        documentId,
        storedChunksCount: 0,
        success: false,
      };
    }

    // Convert embedded chunks into the common vector document format.
    const records: VectorDocumentRecord[] = embeddedChunks.map((chunk) => ({
      id: chunk.id || crypto.randomUUID(),
      documentId,
      text: chunk.pageContent,
      vector: chunk.embedding,
      metadata: chunk.metadata,
      createdAt: new Date(),
    }));

    // Delegate the actual Qdrant storage operation.
    await this.storeRecords(records);

    return {
      documentId,
      storedChunksCount: records.length,
      success: true,
    };
  }

  // Stores vector records in Qdrant using the upsert operation.
  public async storeRecords(records: VectorDocumentRecord[]): Promise<void> {
    // Nothing needs to be stored when the records array is empty.
    if (!records || records.length === 0) {
      return;
    }

    // Ensure every record contains a valid embedding vector.
    const emptyVectorChunk = records.find(
      (r) => !r.vector || r.vector.length === 0,
    );
    if (emptyVectorChunk) {
      throw new Error(
        `Cannot store chunk "${emptyVectorChunk.id}" into Qdrant: vector array is empty.`,
      );
    }

    // Initialize the collection using the embedding dimensions.
    const vectorSize = records[0].vector.length;
    await this.ensureCollectionExists(vectorSize);

    console.log(
      `[QdrantVectorStoreAdapter] Upserting ${records.length} chunk(s) (dimension: ${vectorSize}) into "${this.collectionName}"...`,
    );

    // Convert application records into the point format expected by Qdrant.
    const points = records.map((record) => ({
      id: record.id,
      vector: record.vector,
      payload: {
        documentId: record.documentId,
        ...(record.ingestionId ? { ingestionId: record.ingestionId } : {}),
        ...(record.chunkId ? { chunkId: record.chunkId } : {}),
        ...(record.chunkIndex !== undefined
          ? { chunkIndex: record.chunkIndex }
          : {}),
        ...(record.documentVersion !== undefined
          ? { documentVersion: record.documentVersion }
          : {}),
        text: record.text,
        ...record.metadata,
        createdAt: record.createdAt.toISOString(),
      },
    }));

    // Upsert inserts new points or updates existing points with the same IDs.
    await this.client.upsert(this.collectionName, {
      wait: true,
      points,
    });

    console.log(
      `[QdrantVectorStoreAdapter] Successfully saved ${records.length} point(s) in Qdrant.`,
    );
  }

  // Converts a text query into an embedding and searches for similar chunks.
  public async searchSimilar(
    query: string,
    topK: number,
    filter?: VectorSearchFilter,
  ): Promise<TextDocument<ChunkMetadata>[]> {
    // Validate the search query before generating its embedding.
    const cleanQuery = query?.trim();
    if (!cleanQuery) {
      throw new Error("Search query cannot be empty.");
    }

    console.log(
      `[QdrantVectorStoreAdapter] Searching similar chunks for query: "${cleanQuery}" (topK: ${topK})...`,
    );

    // Generate a vector representation of the query using the embedding provider.
    const queryVector = await this.embedding.embedQuery(cleanQuery);
    return this.searchSimilarByVector(queryVector, topK, filter);
  }

  // Searches using an already-generated query vector.
  public async searchSimilarByVector(
    queryVector: number[],
    topK: number,
    filter?: VectorSearchFilter,
  ): Promise<TextDocument<ChunkMetadata>[]> {
    // Retrieve raw matching records and their similarity scores.
    const searchResults = await this.searchRawByVector(
      queryVector,
      topK,
      filter,
    );

    // Convert search results into provider-neutral TextDocument objects.
    return searchResults.map((result) => {
      const enrichedMetadata: ChunkMetadata = {
        ...result.record.metadata,
        score: result.score,
      };

      return {
        pageContent: result.record.text,
        metadata: enrichedMetadata,
      };
    });
  }

  // Maps raw Qdrant point payloads back into neutral VectorDocumentRecord objects.
  private mapPointToRecord(
    point: { id: string | number; payload?: Record<string, unknown> | null },
    fallbackDocumentId = "",
  ): VectorDocumentRecord {
    // Extract the stored payload containing text and document metadata.
    const payload = (point.payload || {}) as Record<string, unknown>;

    // Reconstruct the chunk metadata from the Qdrant payload.
    const metadata: ChunkMetadata = {
      source: String(payload.source || payload.fileName || "unknown"),
      fileName: String(payload.fileName || "unknown"),
      fileSize: Number(payload.fileSize || 0),
      mimeType: String(payload.mimeType || "text/plain"),
      page: payload.page !== undefined ? Number(payload.page) : undefined,
      totalPages:
        payload.totalPages !== undefined
          ? Number(payload.totalPages)
          : undefined,
      chunkIndex: Number(payload.chunkIndex || 1),
      totalChunks: Number(payload.totalChunks || 1),
      characterCount: Number(payload.characterCount || 0),
    };

    // Convert the Qdrant point into the application's common record format.
    return {
      id: String(point.id),
      documentId: String(payload.documentId || fallbackDocumentId),
      text: String(payload.text || ""),
      vector: [],
      metadata,
      createdAt: payload.createdAt
        ? new Date(String(payload.createdAt))
        : new Date(),
    };
  }

  // Performs the actual vector search against Qdrant.
  private async searchRawByVector(
    queryEmbedding: number[],
    topK: number,
    filter?: VectorSearchFilter,
  ): Promise<VectorSearchResult[]> {
    // Reject empty query vectors before sending a database request.
    if (!queryEmbedding || queryEmbedding.length === 0) {
      throw new Error("Search query vector cannot be empty.");
    }

    // Ensure the collection exists with the correct vector dimensions.
    await this.ensureCollectionExists(queryEmbedding.length);

    console.log(
      `[QdrantVectorStoreAdapter] Searching top ${topK} matches in "${this.collectionName}"...`,
    );

    // Build Qdrant filter conditions for the requested document properties.
    const mustConditions: Array<{ key: string; match: { value: unknown } }> =
      [];

    if (filter?.documentId) {
      mustConditions.push({
        key: "documentId",
        match: { value: filter.documentId },
      });
    }

    if (filter?.fileName) {
      mustConditions.push({
        key: "fileName",
        match: { value: filter.fileName },
      });
    }

    // Apply filters only when at least one condition is provided.
    const qdrantFilter =
      mustConditions.length > 0 ? { must: mustConditions } : undefined;

    // Query Qdrant for the most similar vectors and include their payloads.
    const response = await this.client.query(this.collectionName, {
      query: queryEmbedding,
      limit: topK,
      filter: qdrantFilter,
      with_payload: true,
    });

    // Convert Qdrant points into application records with similarity scores.
    const points = response.points || [];
    return points.map((point) => ({
      record: this.mapPointToRecord(point),
      score: point.score,
    }));
  }

  // Retrieves all stored vector records associated with a document.
  public async findByDocumentId(
    documentId: string,
  ): Promise<VectorDocumentRecord[]> {
    await this.ensureCollectionExists();

    // Scroll through Qdrant points matching the document ID.
    const result = await this.client.scroll(this.collectionName, {
      filter: {
        must: [
          {
            key: "documentId",
            match: { value: documentId },
          },
        ],
      },
      with_payload: true,
      with_vector: false,
      limit: 1000,
    });

    // Convert the retrieved points into application records.
    return (result.points || []).map((point) =>
      this.mapPointToRecord(point, documentId),
    );
  }

  // Deletes all vector chunks belonging to a specific document.
  public async deleteByDocumentId(documentId: string): Promise<boolean> {
    await this.ensureCollectionExists();

    console.log(
      `[QdrantVectorStoreAdapter] Deleting chunks for documentId "${documentId}" from Qdrant...`,
    );

    // Delete points whose payload contains the specified document ID.
    await this.client.delete(this.collectionName, {
      wait: true,
      filter: {
        must: [
          {
            key: "documentId",
            match: { value: documentId },
          },
        ],
      },
    });

    return true;
  }

  // Returns the total number of points stored in the collection.
  public async count(): Promise<number> {
    await this.ensureCollectionExists();
    const result = await this.client.count(this.collectionName);
    return result.count;
  }
}

// Creates the default Qdrant adapter instance for the application.
export const qdrantVectorStoreAdapter = new QdrantVectorStoreAdapter();
