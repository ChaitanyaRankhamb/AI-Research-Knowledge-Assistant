import type { TransactionSession } from "../common/persistence";
import type { NewOutboxEvent, OutboxEvent } from "./outboxEvent";

/**
 * Port interface decoupling transactional outbox persistence and lease claiming
 * from any specific database implementation.
 */
export interface IOutboxEventRepository {
  insertEvents(
    events: readonly NewOutboxEvent[],
    session?: TransactionSession,
  ): Promise<OutboxEvent[]>;
  findByEventId(
    eventId: string,
    session?: TransactionSession,
  ): Promise<OutboxEvent | null>;
  claimByEventId(
    eventId: string,
    workerId: string,
    now?: Date,
  ): Promise<OutboxEvent | null>;
  claimNextBatch(
    workerId: string,
    limit: number,
    now?: Date,
  ): Promise<OutboxEvent[]>;
  markPublished(
    eventId: string,
    workerId: string,
    publishedAt?: Date,
  ): Promise<boolean>;
  markFailedAttempt(
    eventId: string,
    workerId: string,
    error: string,
    nextAttemptAt: Date | null,
  ): Promise<"pending" | "failed" | null>;
  deleteUnpublishedByAggregateIds(
    aggregateIds: readonly string[],
    session?: TransactionSession,
  ): Promise<number>;
}
