import { ClientSession } from "mongoose";
import type { TransactionSession } from "../../../entities/common/persistence";
import {
  DEFAULT_CHUNK_LEASE_MS,
  type ChunkLeaseStage,
  type ChunkStorageRecord,
} from "../../../entities/chunk-storage/chunkStorage";
import type {
  ChunkEmbeddingUpdate,
  ChunkStatusSummary,
  CreateChunkStorageInput,
  IChunkStorageRepository,
} from "../../../entities/chunk-storage/chunkStorageRepo";
import { ChunkStorageModel, type IChunkStorage } from "./chunkStorageModel";

const INSERT_SLICE_SIZE = 500;

/**
 * Maps a Mongoose ChunkStorage document to a DB-agnostic ChunkStorageRecord.
 */
function docToChunkRecord(doc: IChunkStorage): ChunkStorageRecord {
  return {
    id: doc._id.toString(),
    ingestionId: doc.ingestionId,
    documentId: doc.documentId,
    documentVersion: doc.documentVersion,
    chunkIndex: doc.chunkIndex,
    chunkId: doc.chunkId,
    chunkText: doc.chunkText,
    metadata: doc.metadata,
    embedding: doc.embedding ? [...doc.embedding] : null,
    embeddingStatus: doc.embeddingStatus,
    storageStatus: doc.storageStatus,
    leaseOwner: doc.leaseOwner ?? null,
    leaseExpiresAt: doc.leaseExpiresAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * MongoDB Mongoose adapter implementing IChunkStorageRepository.
 */
export class MongoChunkStorageRepository implements IChunkStorageRepository {
  /**
   * Inserts all chunks inside the caller's transaction in safe slices so either
   * all chunks commit or none are persisted.
   */
  async insertAllInTransaction(
    chunks: CreateChunkStorageInput[],
    session: TransactionSession,
  ): Promise<number> {
    if (chunks.length === 0) return 0;

    const clientSession = session as ClientSession | undefined;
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
        session: clientSession,
        ordered: true,
      });
    }

    return chunks.length;
  }

  async countByIngestionId(
    ingestionId: string,
    session?: TransactionSession,
  ): Promise<number> {
    if (!ingestionId.trim()) return 0;

    const clientSession = session as ClientSession | undefined;
    return ChunkStorageModel.countDocuments({ ingestionId })
      .session(clientSession ?? null)
      .exec();
  }

  async findByIngestionId(
    ingestionId: string,
    session?: TransactionSession,
  ): Promise<ChunkStorageRecord[]> {
    if (!ingestionId.trim()) return [];

    const clientSession = session as ClientSession | undefined;
    const docs = await ChunkStorageModel.find({ ingestionId })
      .sort({ chunkIndex: 1 })
      .session(clientSession ?? null)
      .exec();

    return docs.map(docToChunkRecord);
  }

  /**
   * Atomically claims up to `batchSize` chunks that need embedding (pending or expired lease).
   */
  async claimChunksForEmbedding(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs: number = DEFAULT_CHUNK_LEASE_MS,
  ): Promise<ChunkStorageRecord[]> {
    return this.claimChunksForStage(
      ingestionId,
      workerId,
      batchSize,
      leaseMs,
      "embedding",
    );
  }

  /**
   * Persists generated embeddings and marks embeddingStatus = "completed"
   * in the same atomic MongoDB update for each claimed chunk.
   */
  async saveEmbeddingsCompleted(
    ingestionId: string,
    workerId: string,
    updates: ChunkEmbeddingUpdate[],
  ): Promise<number> {
    if (!ingestionId.trim() || !workerId.trim() || updates.length === 0) {
      return 0;
    }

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
    await this.releaseStageLeases(ingestionId, workerId, chunkIds, "embedding");
  }

  /**
   * Atomically claims up to `batchSize` embedded chunks waiting for vector persistence.
   */
  async claimChunksForStorage(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs: number = DEFAULT_CHUNK_LEASE_MS,
  ): Promise<ChunkStorageRecord[]> {
    return this.claimChunksForStage(
      ingestionId,
      workerId,
      batchSize,
      leaseMs,
      "storage",
    );
  }

  /**
   * Marks claimed chunks as storageStatus = "completed" only after vector upsert succeeds.
   */
  async markStorageCompleted(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<number> {
    if (!ingestionId.trim() || !workerId.trim() || chunkIds.length === 0) {
      return 0;
    }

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
   * Releases vector storage leases back to "pending" when an upsert fails.
   */
  async releaseStorageLeases(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<void> {
    await this.releaseStageLeases(ingestionId, workerId, chunkIds, "storage");
  }

  /**
   * Checks whether another worker holds an active (unexpired) lease in the given stage.
   */
  async hasActiveLease(
    ingestionId: string,
    stage: ChunkLeaseStage,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (!ingestionId.trim()) return false;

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
    if (!ingestionId.trim()) {
      return { totalChunks: 0, incompleteEmbeddings: 0, incompleteStorage: 0 };
    }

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

  private async claimChunksForStage(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs: number,
    stage: ChunkLeaseStage,
  ): Promise<ChunkStorageRecord[]> {
    if (!ingestionId.trim() || !workerId.trim() || batchSize <= 0) {
      return [];
    }

    const statusField =
      stage === "embedding" ? "embeddingStatus" : "storageStatus";
    const baseFilter: Record<string, unknown> = { ingestionId };
    if (stage === "storage") {
      baseFilter.embeddingStatus = "completed";
    }

    const claimed: ChunkStorageRecord[] = [];
    for (let i = 0; i < batchSize; i++) {
      const now = new Date();
      const doc = await ChunkStorageModel.findOneAndUpdate(
        {
          ...baseFilter,
          $or: [
            { [statusField]: "pending" },
            {
              [statusField]: "processing",
              leaseExpiresAt: { $lte: now },
            },
          ],
        },
        {
          $set: {
            [statusField]: "processing",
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
      claimed.push(docToChunkRecord(doc));
    }

    return claimed;
  }

  private async releaseStageLeases(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
    stage: ChunkLeaseStage,
  ): Promise<void> {
    if (!ingestionId.trim() || !workerId.trim() || chunkIds.length === 0) {
      return;
    }

    const statusField =
      stage === "embedding" ? "embeddingStatus" : "storageStatus";

    await ChunkStorageModel.updateMany(
      {
        ingestionId,
        chunkId: { $in: chunkIds },
        [statusField]: "processing",
        leaseOwner: workerId,
      },
      {
        $set: {
          [statusField]: "pending",
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      },
    ).exec();
  }
}

export const mongoChunkStorageRepository = new MongoChunkStorageRepository();
