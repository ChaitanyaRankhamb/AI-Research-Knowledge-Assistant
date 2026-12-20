
import { randomUUID } from "node:crypto";

// Centralized list of predefined outbox event types.
export const OUTBOX_EVENT_TYPES = {
  RESEARCH_REQUESTED: "researchRequested",
  RESEARCH_SESSION_CREATED: "researchSessionCreated",
  SESSION_NAMING_REQUESTED: "sessionNamingRequested",
} as const;

// Extracts predefined event values for autocomplete and compile-time type safety.
export type KnownOutboxEventType =
  (typeof OUTBOX_EVENT_TYPES)[keyof typeof OUTBOX_EVENT_TYPES];

// Allows both predefined and future event types without changing the outbox contract.
export type OutboxEventType = KnownOutboxEventType | (string & {});

// Represents the lifecycle status of an outbox event.
export type OutboxEventStatus =
  | "pending"
  | "processing"
  | "published"
  | "failed";

// Identifies the business entity associated with an event.
export type OutboxAggregateType =
  | "ResearchExecution"
  | "ResearchSession"
  | (string & {});

// Defines the research workflow phase to be executed.
export type ResearchRequestedPhase = "plan" | "replan" | "execute";

// Payload required to initiate or continue research execution.
export type ResearchRequestedPayload = {
  executionId: string;
  phase: ResearchRequestedPhase;
  retryCount: number;
};

// Payload containing details of a newly created research session.
export type ResearchSessionCreatedPayload = {
  sessionId: string;
  userId: string;
};

// Payload required to trigger AI-based session naming.
export type SessionNamingRequestedPayload = {
  sessionId: string;
  userId: string;
};

// Represents a complete outbox event stored in MongoDB.
export interface OutboxEvent<
  TPayload extends Record<string, unknown> = Record<string, unknown>,
> {
  eventId: string;                  // Unique identifier for the event.
  eventType: OutboxEventType;       // Identifies which event occurred.
  aggregateType: OutboxAggregateType; // Type of business entity affected.
  aggregateId: string;              // ID of the affected business entity.
  payload: TPayload;                // Data required by the event consumer.
  status: OutboxEventStatus;        // Current publication status.
  attemptCount: number;             // Number of publication attempts.
  maxAttempts: number;              // Maximum allowed publication attempts.
  nextAttemptAt: Date;              // Earliest time the event can be retried.
  leaseOwner?: string | null;       // Identifies the publisher holding the lease.
  leaseExpiresAt?: Date | null;     // Time after which the lease expires.
  heartbeatAt?: Date | null;        // Last heartbeat from the publisher.
  publishedAt?: Date | null;        // Timestamp of successful publication.
  lastError?: string | null;        // Details of the most recent publication failure.
  createdAt: Date;                  // Event creation timestamp.
  updatedAt: Date;                  // Last event update timestamp.
}

// Defines the minimum data required to create a new outbox event.
export interface NewOutboxEvent<
  TPayload extends Record<string, unknown> = Record<string, unknown>,
> {
  eventId?: string;                 // Optional event ID; generated if not provided.
  eventType: OutboxEventType;
  aggregateType: OutboxAggregateType;
  aggregateId: string;
  payload: TPayload;
  maxAttempts?: number;              // Overrides the default retry limit.
  nextAttemptAt?: Date;              // Optional initial publication time.
}

// Default maximum number of attempts for publishing an event.
export const DEFAULT_OUTBOX_MAX_ATTEMPTS = 10;

/**
 * Creates an event requesting asynchronous research execution.
 * The execution ID identifies the affected ResearchExecution.
 */
export function createResearchRequestedOutboxEvent(
  payload: ResearchRequestedPayload,
): NewOutboxEvent<ResearchRequestedPayload> {
  return {
    eventId: randomUUID(),
    eventType: OUTBOX_EVENT_TYPES.RESEARCH_REQUESTED,
    aggregateType: "ResearchExecution",
    aggregateId: payload.executionId,
    payload,
  };
}

/**
 * Creates an event indicating that a new research session has been persisted.
 */
export function createResearchSessionCreatedOutboxEvent(
  payload: ResearchSessionCreatedPayload,
): NewOutboxEvent<ResearchSessionCreatedPayload> {
  return {
    eventId: randomUUID(),
    eventType: OUTBOX_EVENT_TYPES.RESEARCH_SESSION_CREATED,
    aggregateType: "ResearchSession",
    aggregateId: payload.sessionId,
    payload,
  };
}

/**
 * Creates an event requesting AI-based session title generation.
 * Can also be used when session naming needs to be retried.
 */
export function createSessionNamingRequestedOutboxEvent(
  payload: SessionNamingRequestedPayload,
): NewOutboxEvent<SessionNamingRequestedPayload> {
  return {
    eventId: randomUUID(),
    eventType: OUTBOX_EVENT_TYPES.SESSION_NAMING_REQUESTED,
    aggregateType: "ResearchSession",
    aggregateId: payload.sessionId,
    payload,
  };
}
