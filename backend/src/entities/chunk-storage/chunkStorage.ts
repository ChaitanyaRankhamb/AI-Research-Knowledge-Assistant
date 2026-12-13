export const DEFAULT_CHUNK_LEASE_MS = 2 * 60 * 1000;

export type ChunkStageStatus = "pending" | "processing" | "completed";
export type ChunkLeaseStage = "embedding" | "storage";

/**
 * Provenance and pagination metadata carried by each split document chunk.
 */
export interface ChunkStorageMetadata {
  source: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  page?: number;
  totalPages?: number;
  chunkIndex: number;
  totalChunks: number;
  characterCount: number;
  [key: string]: unknown;
}

/**
 * Storage-agnostic domain record representing one persistent document chunk
 * tracked across split, embedding, and vector-storage stages.
 */
export interface ChunkStorageRecord {
  id?: string;
  ingestionId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  chunkId: string;
  chunkText: string;
  metadata: ChunkStorageMetadata;
  embedding: number[] | null;
  embeddingStatus: ChunkStageStatus;
  storageStatus: ChunkStageStatus;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Generates a deterministic chunk identifier (`documentId:documentVersion:chunkIndex`)
 * so chunk persistence remains idempotent across retries.
 */
export function buildDeterministicChunkId(
  documentId: string,
  documentVersion: number,
  chunkIndex: number,
): string {
  return `${documentId}:${documentVersion}:${chunkIndex}`;
}
