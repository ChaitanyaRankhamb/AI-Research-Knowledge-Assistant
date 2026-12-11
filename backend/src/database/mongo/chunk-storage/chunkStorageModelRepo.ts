import { ClientSession } from "mongoose";
import { createHash } from "node:crypto";
import type { ChunkMetadata } from "../../../modules/research-query/langchain/text-splitter";
import {
  ChunkStorageModel,
  type IChunkStorage,
} from "./chunkStorageModel";

export const CHUNK_LEASE_MS = 2 * 60 * 1000;
const INSERT_SLICE_SIZE = 500;

export interface CreateChunkStorageInput {
  ingestionId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  chunkId: string;
  chunkText: string;
  metadata: ChunkMetadata;
}

export interface ChunkStatusSummary {
  totalChunks: number;
  incompleteEmbeddings: number;
  incompleteStorage: number;
}

/**
 * Generates a deterministic chunk identifier: documentId:documentVersion:chunkIndex
 */
export function buildDeterministicChunkId(
  documentId: string,
  documentVersion: number,
  chunkIndex: number,
): string {
  return `${documentId}:${documentVersion}:${chunkIndex}`;
}

/**
 * Generates a deterministic UUID string compatible with Qdrant point ID requirements
 * from an arbitrary deterministic seed (e.g. ingestionId + chunkId).
 */
export function buildDeterministicQdrantPointId(seed: string): string {
  const hash = createHash("sha256").update(seed).digest("hex");
  // Format 128-bit slice as RFC 4122 v4/v5-shaped UUID so Qdrant accepts it reliably.
  const part1 = hash.slice(0, 8);
  const part2 = hash.slice(8, 12);
  const part3 = `5${hash.slice(13, 16)}`;
  const variantNibble = ((parseInt(hash.slice(16, 17), 16) & 0x3) | 0x8).toString(
    16,
  );
  const part4 = `${variantNibble}${hash.slice(17, 20)}`;
  const part5 = hash.slice(20, 32);
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}

export class MongoChunkStorageRepository {
  /**
   * Inserts all chunks inside the caller's MongoDB transaction in safe slices
   * so either 100% of chunks commit or 0% are persisted.
   */
  async insertAllInTransaction(
    chunks: CreateChunkStorageInput[],
    session: ClientSession,
  ): Promise<number> {
    if (chunks.length === 0) return 0;

    for (let i = 0; i < chunks.length; i += INSERT_SLICE_SIZE) {
      const slice = chunks.slice(i, i + INSERT_SLICE_SIZE).map((chunk) => ({
        ...chunk,
        embedding: null,
        embeddingStatus: "pending" as const,
        storageStatus: "pending" as const,
        leaseOwner: null,
        leaseExpiresAt: null,
      }));

      await ChunkStorageModel.insertMany(slice, {
        session,
        ordered: true,
      });
    }

    return chunks.length;
  }

  async countByIngestionId(
    ingestionId: string,
    session?: ClientSession,
  ): Promise<number> {
    return ChunkStorageModel.countDocuments({ ingestionId })
      .session(session ?? null)
      .exec();
  }

  async findByIngestionId(
    ingestionId: string,
    session?: ClientSession,
  ): Promise<IChunkStorage[]> {
    return ChunkStorageModel.find({ ingestionId })
      .sort({ chunkIndex: 1 })
      .session(session ?? null)
      .exec();
  }

  /**
   * Atomically claims up to `batchSize` chunks that need embedding (pending or expired lease).
   * Using conditional findOneAndUpdate guarantees two concurrent workers never claim the same chunk.
   */
  async claimChunksForEmbedding(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs: number = CHUNK_LEASE_MS,
  ): Promise<IChunkStorage[]> {
    const claimed: IChunkStorage[] = [];

    for (let i = 0; i < batchSize; i++) {
      const now = new Date();
      const doc = await ChunkStorageModel.findOneAndUpdate(
        {
          ingestionId,
          $or: [
            { embeddingStatus: "pending" },
            {
              embeddingStatus: "processing",
              leaseExpiresAt: { $lte: now },
            },
          ],
        },
        {
          $set: {
            embeddingStatus: "processing",
            leaseOwner: workerId,
            leaseExpiresAt: new Date(now.getTime() + leaseMs),
          },
        },
        {
          sort: { chunkIndex: 1 },
          returnDocument: "after",
        },
      ).exec();

      if (!doc) break;
      claimed.push(doc);
    }

    return claimed;
  }

  /**
   * Persists generated embeddings and marks embeddingStatus = "completed"
   * in the same atomic MongoDB update for each claimed chunk.
   */
  async saveEmbeddingsCompleted(
    ingestionId: string,
    workerId: string,
    updates: Array<{ chunkId: string; embedding: number[] }>,
  ): Promise<number> {
    if (updates.length === 0) return 0;

    const result = await ChunkStorageModel.bulkWrite(
      updates.map((item) => ({
        updateOne: {
          filter: {
            ingestionId,
            chunkId: item.chunkId,
            embeddingStatus: "processing",
            leaseOwner: workerId,
          },
          update: {
            $set: {
              embedding: item.embedding,
              embeddingStatus: "completed",
              leaseOwner: null,
              leaseExpiresAt: null,
            },
          },
        },
      })),
      { ordered: true },
    );

    return result.modifiedCount;
  }

  /**
   * Releases embedding leases back to "pending" when a batch fails so retries
   * can immediately reclaim them without waiting for lease expiry.
   */
  async releaseEmbeddingLeases(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<void> {
    if (chunkIds.length === 0) return;

    await ChunkStorageModel.updateMany(
      {
        ingestionId,
        chunkId: { $in: chunkIds },
        embeddingStatus: "processing",
        leaseOwner: workerId,
      },
      {
        $set: {
          embeddingStatus: "pending",
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      },
    ).exec();
  }

  /**
   * Atomically claims up to `batchSize` embedded chunks waiting for Qdrant persistence.
   */
  async claimChunksForStorage(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs: number = CHUNK_LEASE_MS,
  ): Promise<IChunkStorage[]> {
    const claimed: IChunkStorage[] = [];

    for (let i = 0; i < batchSize; i++) {
      const now = new Date();
      const doc = await ChunkStorageModel.findOneAndUpdate(
        {
          ingestionId,
          embeddingStatus: "completed",
          $or: [
            { storageStatus: "pending" },
            {
              storageStatus: "processing",
              leaseExpiresAt: { $lte: now },
            },
          ],
        },
        {
          $set: {
            storageStatus: "processing",
            leaseOwner: workerId,
            leaseExpiresAt: new Date(now.getTime() + leaseMs),
          },
        },
        {
          sort: { chunkIndex: 1 },
          returnDocument: "after",
        },
      ).exec();

      if (!doc) break;
      claimed.push(doc);
    }

    return claimed;
  }

  /**
   * Marks claimed chunks as storageStatus = "completed" only after Qdrant confirms upsert.
   */
  async markStorageCompleted(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<number> {
    if (chunkIds.length === 0) return 0;

    const result = await ChunkStorageModel.updateMany(
      {
        ingestionId,
        chunkId: { $in: chunkIds },
        storageStatus: "processing",
        leaseOwner: workerId,
      },
      {
        $set: {
          storageStatus: "completed",
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      },
    ).exec();

    return result.modifiedCount;
  }

  /**
   * Releases Qdrant storage leases back to "pending" when an upsert fails.
   */
  async releaseStorageLeases(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<void> {
    if (chunkIds.length === 0) return;

    await ChunkStorageModel.updateMany(
      {
        ingestionId,
        chunkId: { $in: chunkIds },
        storageStatus: "processing",
        leaseOwner: workerId,
      },
      {
        $set: {
          storageStatus: "pending",
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      },
    ).exec();
  }

  /**
   * Checks whether another worker still holds an active (unexpired) lease
   * on any chunk in the specified stage.
   */
  async hasActiveLease(
    ingestionId: string,
    stage: "embedding" | "storage",
    now: Date = new Date(),
  ): Promise<boolean> {
    const statusField =
      stage === "embedding" ? "embeddingStatus" : "storageStatus";
    const count = await ChunkStorageModel.countDocuments({
      ingestionId,
      [statusField]: "processing",
      leaseExpiresAt: { $gt: now },
    }).exec();

    return count > 0;
  }

  /**
   * Returns overall chunk counts so ingestion completion can verify 100% completion.
   */
  async getStatusSummary(ingestionId: string): Promise<ChunkStatusSummary> {
    const [totalChunks, incompleteEmbeddings, incompleteStorage] =
      await Promise.all([
        ChunkStorageModel.countDocuments({ ingestionId }).exec(),
        ChunkStorageModel.countDocuments({
          ingestionId,
          embeddingStatus: { $ne: "completed" },
        }).exec(),
        ChunkStorageModel.countDocuments({
          ingestionId,
          storageStatus: { $ne: "completed" },
        }).exec(),
      ]);

    return {
      totalChunks,
      incompleteEmbeddings,
      incompleteStorage,
    };
  }
}

export const chunkStorageRepository = new MongoChunkStorageRepository();
