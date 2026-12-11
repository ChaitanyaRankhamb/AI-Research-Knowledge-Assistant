import mongoose, { Document, Schema } from "mongoose";
import type { ChunkMetadata } from "../../../modules/research-query/langchain/text-splitter";

export type ChunkStageStatus = "pending" | "processing" | "completed";

export interface IChunkStorage extends Document {
  ingestionId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  chunkId: string;
  chunkText: string;
  metadata: ChunkMetadata;
  embedding: number[] | null;
  embeddingStatus: ChunkStageStatus;
  storageStatus: ChunkStageStatus;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const chunkStorageSchema = new Schema<IChunkStorage>(
  {
    ingestionId: { type: String, required: true, trim: true },
    documentId: { type: String, required: true, trim: true },
    documentVersion: { type: Number, required: true, min: 1, default: 1 },
    chunkIndex: { type: Number, required: true, min: 0 },
    chunkId: { type: String, required: true, trim: true },
    chunkText: { type: String, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    embedding: { type: [Number], default: null },
    embeddingStatus: {
      type: String,
      enum: ["pending", "processing", "completed"],
      default: "pending",
      required: true,
    },
    storageStatus: {
      type: String,
      enum: ["pending", "processing", "completed"],
      default: "pending",
      required: true,
    },
    leaseOwner: { type: String, default: null },
    leaseExpiresAt: { type: Date, default: null },
  },
  {
    collection: "ChunkStorage",
    timestamps: true,
    versionKey: "__v",
  },
);

// Guarantee idempotent chunk persistence per ingestion and fast stage queries.
chunkStorageSchema.index({ ingestionId: 1, chunkId: 1 }, { unique: true });
chunkStorageSchema.index({ ingestionId: 1, embeddingStatus: 1 });
chunkStorageSchema.index({ ingestionId: 1, storageStatus: 1 });
chunkStorageSchema.index({ documentId: 1, documentVersion: 1 });

export const ChunkStorageModel =
  mongoose.models.ChunkStorage ||
  mongoose.model<IChunkStorage>("ChunkStorage", chunkStorageSchema);
