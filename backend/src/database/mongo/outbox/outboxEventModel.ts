
import mongoose, { Document, Schema } from "mongoose";
import type {
  OutboxAggregateType,
  OutboxEventStatus,
  OutboxEventType,
} from "../../../entities/outbox/outboxEvent";

// Defines the structure of an outbox event document stored in MongoDB.
export interface IOutboxEvent extends Document {
  eventId: string;
  eventType: OutboxEventType;
  aggregateType: OutboxAggregateType;
  aggregateId: string;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  leaseOwner?: string | null;
  leaseExpiresAt?: Date | null;
  heartbeatAt?: Date | null;
  publishedAt?: Date | null;
  lastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// Defines the MongoDB schema for storing and managing outbox events.
const outboxEventSchema = new Schema<IOutboxEvent>(
  {
    // Unique identifier used to track and deduplicate an event.
    eventId: { type: String, required: true, trim: true },

    // Identifies the event that needs to be published.
    eventType: { type: String, required: true, trim: true },

    // Identifies the type of business entity associated with the event.
    aggregateType: { type: String, required: true, trim: true },

    // Stores the ID of the affected business entity.
    aggregateId: { type: String, required: true, trim: true },

    // Stores event data required by the consumer.
    payload: { type: Schema.Types.Mixed, required: true, default: {} },

    // Tracks the current publication lifecycle of the event.
    status: {
      type: String,
      enum: ["pending", "processing", "published", "failed"],
      default: "pending",
      required: true,
    },

    // Tracks how many times the publisher has attempted to publish the event.
    attemptCount: { type: Number, min: 0, default: 0, required: true },

    // Defines the maximum number of allowed publication attempts.
    maxAttempts: { type: Number, min: 1, default: 10, required: true },

    // Determines when the event becomes eligible for publication or retry.
    nextAttemptAt: { type: Date, required: true, default: () => new Date() },

    // Identifies the publisher instance currently processing the event.
    leaseOwner: { type: String, default: null },

    // Defines when the current publisher's processing lease expires.
    leaseExpiresAt: { type: Date, default: null },

    // Records the last heartbeat received from the publisher.
    heartbeatAt: { type: Date, default: null },

    // Records when the event was successfully published to the message queue.
    publishedAt: { type: Date, default: null },

    // Stores the most recent error encountered during publication.
    lastError: { type: String, default: null },
  },
  {
    collection: "OutboxEvents",
    timestamps: true, // Automatically maintains createdAt and updatedAt.
    versionKey: "__v",
  },
);

// Ensures that every event has a unique identifier.
outboxEventSchema.index({ eventId: 1 }, { unique: true });

// Helps the publisher efficiently find pending events eligible for publication or retry.
outboxEventSchema.index({ status: 1, nextAttemptAt: 1, createdAt: 1 });

// Helps identify processing events whose publisher leases have expired.
outboxEventSchema.index({ status: 1, leaseExpiresAt: 1 });

// Helps retrieve events belonging to a particular business entity and status.
outboxEventSchema.index({ aggregateId: 1, status: 1 });

// Automatically deletes published outbox entries after 7 days.
// Unpublished records have publishedAt: null and are not expired by this index.
outboxEventSchema.index(
  { publishedAt: 1 },
  { expireAfterSeconds: 7 * 24 * 60 * 60 },
);

// Reuses the existing model if registered; otherwise creates a new Mongoose model.
export const OutboxEventModel =
  mongoose.models.OutboxEvent ||
  mongoose.model<IOutboxEvent>("OutboxEvent", outboxEventSchema);
