import mongoose, { Document, Schema, Types } from "mongoose";
import type { IdempotencyOperationType } from "../../../entities/idempotency-records/idempotencyRecord";

export type { IdempotencyOperationType };

export interface IIdempotencyRequest extends Document {
  idempotencyKey: string;
  userId: Types.ObjectId;
  sessionId: string | null;
  operation: IdempotencyOperationType;
  requestHash: string;
  executionId: string;
  createdAt: Date;
  updatedAt: Date;
}

const idempotencyRequestSchema = new Schema<IIdempotencyRequest>(
  {
    idempotencyKey: { type: String, required: true, trim: true },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    sessionId: { type: String, default: null },
    operation: {
      type: String,
      enum: ["generate_plan", "edit_plan", "approve_plan", "auto"],
      required: true,
    },
    requestHash: { type: String, required: true },
    executionId: { type: String, required: true },
  },
  {
    collection: "IdempotencyRequests",
    timestamps: true,
    versionKey: "__v",
  },
);

// Prevent duplicate idempotency records for the same user, session, operation, and key.
idempotencyRequestSchema.index(
  { userId: 1, sessionId: 1, operation: 1, idempotencyKey: 1 },
  { unique: true },
);
idempotencyRequestSchema.index({ executionId: 1 });
idempotencyRequestSchema.index({ userId: 1, createdAt: -1 });

export const IdempotencyRequestModel =
  mongoose.models.IdempotencyRequest ||
  mongoose.model<IIdempotencyRequest>(
    "IdempotencyRequest",
    idempotencyRequestSchema,
  );
