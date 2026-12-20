
import { randomUUID } from "node:crypto";
import type { ClientSession } from "mongoose";
import type { TransactionSession } from "../../../entities/common/persistence";
import {
  DEFAULT_OUTBOX_MAX_ATTEMPTS,
  type NewOutboxEvent,
  type OutboxEvent,
} from "../../../entities/outbox/outboxEvent";
import type { IOutboxEventRepository } from "../../../entities/outbox/outboxEventRepo";
import { OutboxEventModel, type IOutboxEvent } from "./outboxEventModel";

// Duration for which a worker exclusively owns a claimed event.
const OUTBOX_LEASE_MS = 60 * 1000;

/**
 * Converts a Mongoose document into a plain OutboxEvent entity.
 * Keeps the domain layer independent of Mongoose-specific document properties.
 */
function docToOutboxEvent(doc: IOutboxEvent): OutboxEvent {
  return {
    eventId: doc.eventId,
    eventType: doc.eventType,
    aggregateType: doc.aggregateType,
    aggregateId: doc.aggregateId,
    payload:
      doc.payload && typeof doc.payload === "object"
        ? ({ ...doc.payload } as Record<string, unknown>)
        : {},
    status: doc.status,
    attemptCount: doc.attemptCount,
    maxAttempts: doc.maxAttempts,
    nextAttemptAt: doc.nextAttemptAt,
    leaseOwner: doc.leaseOwner ?? null,
    leaseExpiresAt: doc.leaseExpiresAt ?? null,
    heartbeatAt: doc.heartbeatAt ?? null,
    publishedAt: doc.publishedAt ?? null,
    lastError: doc.lastError ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Builds a filter to find events eligible for processing.
 * Includes pending events ready for retry and processing events with expired leases.
 */
function buildReadyFilter(now: Date): Record<string, unknown> {
  return {
    $or: [ // at least one condition must be true for an event to be eligible
      { status: "pending", nextAttemptAt: { $lte: now } },
      { status: "processing", leaseExpiresAt: { $lte: now } },
    ],
  };
}

/**
 * Builds the atomic update used when a worker claims an event.
 * Assigns ownership, sets the lease expiry, updates the heartbeat, and increments attempts.
 */
function buildClaimUpdate(workerId: string, now: Date): Record<string, unknown> {
  return {
    $set: {
      status: "processing",
      leaseOwner: workerId,
      leaseExpiresAt: new Date(now.getTime() + OUTBOX_LEASE_MS),
      heartbeatAt: now,
    },
    $inc: { attemptCount: 1 },
  };
}

/**
 * MongoDB Mongoose adapter implementing IOutboxEventRepository.
 * Handles persistent storage, retrieval, claiming, and lifecycle updates of outbox events.
 */
export class MongoOutboxEventRepository implements IOutboxEventRepository {

  /**
   * Inserts multiple outbox events into MongoDB.
   * Optionally participates in an existing MongoDB transaction.
   */
  async insertEvents(
    events: readonly NewOutboxEvent[],
    session?: TransactionSession,
  ): Promise<OutboxEvent[]> {
    if (events.length === 0) return [];

    const now = new Date();

    // Normalize event data and apply default values before persistence.
    const docsToInsert = events.map((event) => {
      const eventType = event.eventType.trim();
      const aggregateType = event.aggregateType.trim();
      const aggregateId = event.aggregateId.trim();

      // Reject events with missing mandatory identifiers.
      if (!eventType || !aggregateType || !aggregateId) {
        throw new Error(
          "Outbox event requires non-empty eventType, aggregateType, and aggregateId.",
        );
      }

      return {
        eventId: event.eventId?.trim() || randomUUID(),
        eventType,
        aggregateType,
        aggregateId,
        payload: event.payload ?? {},
        status: "pending" as const,
        attemptCount: 0,
        maxAttempts: event.maxAttempts ?? DEFAULT_OUTBOX_MAX_ATTEMPTS,
        nextAttemptAt: event.nextAttemptAt ?? now,
      };
    });

    // Convert the abstraction's transaction session into a Mongoose session.
    const clientSession = session as ClientSession | undefined;

    // Persist all events sequentially inside the transaction when a session is provided.
    const createdDocs = await OutboxEventModel.create(
      docsToInsert,
      clientSession ? { session: clientSession, ordered: true } : undefined,
    );

    // Return domain entities instead of exposing Mongoose documents.
    return createdDocs.map(docToOutboxEvent);
  }

  /**
   * Finds an outbox event using its unique event ID.
   * Supports transaction-aware reads.
   */
  async findByEventId(
    eventId: string,
    session?: TransactionSession,
  ): Promise<OutboxEvent | null> {
    const cleanId = eventId.trim();
    if (!cleanId) return null;

    const clientSession = session as ClientSession | undefined;

    // Retrieve the event, optionally using the supplied transaction session.
    const doc = await OutboxEventModel.findOne({ eventId: cleanId })
      .session(clientSession ?? null)
      .exec();

    return doc ? docToOutboxEvent(doc) : null;
  }

  /**
   * Atomically claims a specific event for a worker.
   * Prevents multiple workers from claiming the same eligible event simultaneously.
   */
  async claimByEventId(
    eventId: string,
    workerId: string,
    now = new Date(),
  ): Promise<OutboxEvent | null> {
    const cleanEventId = eventId.trim();
    const cleanWorkerId = workerId.trim();
    if (!cleanEventId || !cleanWorkerId) return null;

    // findOneAndUpdate performs the eligibility check and ownership assignment atomically.
    const doc = await OutboxEventModel.findOneAndUpdate(
      {
        eventId: cleanEventId,
        ...buildReadyFilter(now),
      },
      buildClaimUpdate(cleanWorkerId, now),
      { returnDocument: "after" },
    ).exec();

    return doc ? docToOutboxEvent(doc) : null;
  }

  /**
   * Claims the next available batch of events for a worker.
   * Uses atomic updates to prevent competing workers from claiming the same event.
   */
  async claimNextBatch(
    workerId: string,
    limit: number,
    now = new Date(),
  ): Promise<OutboxEvent[]> {
    const cleanWorkerId = workerId.trim();
    if (!cleanWorkerId || limit <= 0) return [];

    const claimed: OutboxEvent[] = [];

    // Claim events individually until the requested batch size is reached.
    for (let i = 0; i < limit; i += 1) {
      const doc = await OutboxEventModel.findOneAndUpdate(
        buildReadyFilter(now),
        buildClaimUpdate(cleanWorkerId, now),
        {
          sort: { nextAttemptAt: 1, createdAt: 1 },
          returnDocument: "after",
        },
      ).exec();

      if (!doc) break;
      claimed.push(docToOutboxEvent(doc));
    }

    return claimed;
  }

  /**
   * Marks an event as published after successful message-queue publication.
   * Only the worker currently owning the event's lease can update it.
   */
  async markPublished(
    eventId: string,
    workerId: string,
    publishedAt = new Date(),
  ): Promise<boolean> {
    const cleanEventId = eventId.trim();
    const cleanWorkerId = workerId.trim();
    if (!cleanEventId || !cleanWorkerId) return false;

    // Verify event status and worker ownership before marking it published.
    const result = await OutboxEventModel.updateOne(
      {
        eventId: cleanEventId,
        status: "processing",
        leaseOwner: cleanWorkerId,
      },
      {
        $set: {
          status: "published",
          publishedAt,
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: null,
        },
      },
    ).exec();

    return result.modifiedCount === 1;
  }

  /**
   * Records a failed publication attempt.
   * Schedules another retry or permanently marks the event as failed.
   */
  async markFailedAttempt(
    eventId: string,
    workerId: string,
    error: string,
    nextAttemptAt: Date | null,
  ): Promise<"pending" | "failed" | null> {
    const cleanEventId = eventId.trim();
    const cleanWorkerId = workerId.trim();
    if (!cleanEventId || !cleanWorkerId) return null;

    // Retrieve the event only if it is still owned by the requesting worker.
    const current = await OutboxEventModel.findOne({
      eventId: cleanEventId,
      status: "processing",
      leaseOwner: cleanWorkerId,
    }).exec();

    if (!current) return null;

    // Decide whether the event can be retried or has exhausted its attempts.
    const terminal =
      nextAttemptAt === null || current.attemptCount >= current.maxAttempts;
    const nextStatus: "pending" | "failed" = terminal ? "failed" : "pending";

    // Update the event status, retry schedule, error details, and lease ownership.
    const result = await OutboxEventModel.updateOne(
      {
        eventId: cleanEventId,
        status: "processing",
        leaseOwner: cleanWorkerId,
      },
      {
        $set: {
          status: nextStatus,
          lastError: error,
          nextAttemptAt: terminal ? current.nextAttemptAt : nextAttemptAt,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      },
    ).exec();

    return result.modifiedCount === 1 ? nextStatus : null;
  }

  /**
   * Deletes unpublished events associated with the supplied aggregate IDs.
   * Supports transaction-aware deletion for atomic cleanup operations.
   */
  async deleteUnpublishedByAggregateIds(
    aggregateIds: readonly string[],
    session?: TransactionSession,
  ): Promise<number> {
    // Remove duplicate and empty IDs before querying MongoDB.
    const ids = Array.from(
      new Set(aggregateIds.map((id) => id.trim()).filter(Boolean)),
    );
    if (ids.length === 0) return 0;

    const clientSession = session as ClientSession | undefined;

    // Delete events that have not been successfully published.
    const result = await OutboxEventModel.deleteMany(
      {
        aggregateId: { $in: ids },
        status: { $in: ["pending", "processing", "failed"] },
      },
      { session: clientSession },
    ).exec();

    return result.deletedCount;
  }
}

// Exports a reusable repository instance for dependency injection.
export const mongoOutboxEventRepository = new MongoOutboxEventRepository();
