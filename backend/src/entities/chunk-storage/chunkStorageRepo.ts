import type { TransactionSession } from "../common/persistence";
import type {
  ChunkLeaseStage,
  ChunkStorageMetadata,
  ChunkStorageRecord,
} from "./chunkStorage";

export interface CreateChunkStorageInput {
  ingestionId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  chunkId: string;
  chunkText: string;
  metadata: ChunkStorageMetadata;
}

export interface ChunkEmbeddingUpdate {
  chunkId: string;
  embedding: number[];
}

export interface ChunkStatusSummary {
  totalChunks: number;
  incompleteEmbeddings: number;
  incompleteStorage: number;
}

/**
 * Port interface decoupling document-chunk persistence and worker lease
 * coordination from MongoDB / Mongoose.
 */
export interface IChunkStorageRepository {
  insertAllInTransaction(
    chunks: CreateChunkStorageInput[],
    session: TransactionSession,
  ): Promise<number>;
  countByIngestionId(
    ingestionId: string,
    session?: TransactionSession,
  ): Promise<number>;
  findByIngestionId(
    ingestionId: string,
    session?: TransactionSession,
  ): Promise<ChunkStorageRecord[]>;
  claimChunksForEmbedding(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs?: number,
  ): Promise<ChunkStorageRecord[]>;
  saveEmbeddingsCompleted(
    ingestionId: string,
    workerId: string,
    updates: ChunkEmbeddingUpdate[],
  ): Promise<number>;
  releaseEmbeddingLeases(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<void>;
  claimChunksForStorage(
    ingestionId: string,
    workerId: string,
    batchSize: number,
    leaseMs?: number,
  ): Promise<ChunkStorageRecord[]>;
  markStorageCompleted(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<number>;
  releaseStorageLeases(
    ingestionId: string,
    workerId: string,
    chunkIds: string[],
  ): Promise<void>;
  hasActiveLease(
    ingestionId: string,
    stage: ChunkLeaseStage,
    now?: Date,
  ): Promise<boolean>;
  getStatusSummary(ingestionId: string): Promise<ChunkStatusSummary>;
}
