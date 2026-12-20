
import {
  OUTBOX_EVENT_TYPES,
  type OutboxEvent,
  type OutboxEventType,
  type ResearchRequestedPayload,
  type ResearchRequestedPhase,
  type SessionNamingRequestedPayload,
} from "../entities/outbox/outboxEvent";
import type {
  ResearchWorkflowQueuePort,
  SessionNamingQueuePort,
} from "../queues";

// Identifies invalid events that should not be retried.
export class NonRetryableOutboxEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableOutboxEventError";
  }
}

// Defines the function signature for outbox event handlers.
export type OutboxEventHandler<
  TPayload extends Record<string, unknown> = Record<string, unknown>,
> = (event: OutboxEvent<TPayload>) => Promise<void>;

// Abstraction that allows the relay to dispatch events without
// depending on specific queue implementations.
export interface OutboxDispatcherPort {
  dispatch(event: OutboxEvent): Promise<void>;
}

// Allowed phases for a research workflow request.
const VALID_PHASES = new Set<ResearchRequestedPhase>([
  "plan",
  "replan",
  "execute",
]);

// Validates and extracts the research request payload.
function parseResearchRequestedPayload(
  payload: Record<string, unknown>,
): ResearchRequestedPayload {
  const executionId =
    typeof payload.executionId === "string" ? payload.executionId.trim() : "";
  const phase = payload.phase as ResearchRequestedPhase;
  const retryCount = payload.retryCount;

  if (
    !executionId ||
    !VALID_PHASES.has(phase) ||
    typeof retryCount !== "number" ||
    !Number.isInteger(retryCount) ||
    retryCount < 0
  ) {
    throw new NonRetryableOutboxEventError(
      "Invalid researchRequested outbox payload.",
    );
  }

  return { executionId, phase, retryCount };
}

// Validates the session naming event payload.
function parseSessionNamingPayload(
  payload: Record<string, unknown>,
  eventType: string,
): SessionNamingRequestedPayload {
  const sessionId =
    typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
  const userId =
    typeof payload.userId === "string" ? payload.userId.trim() : "";

  if (!sessionId || !userId) {
    throw new NonRetryableOutboxEventError(
      `Invalid ${eventType} outbox payload.`,
    );
  }

  return { sessionId, userId };
}

/**
 * Routes events to their registered handlers.
 * Supports multiple handlers for the same event type.
 */
export class OutboxEventDispatcher implements OutboxDispatcherPort {
  // Stores event types and their registered handlers.
  private readonly handlers = new Map<string, OutboxEventHandler[]>();

  constructor(
    initialHandlers: Record<string, OutboxEventHandler | OutboxEventHandler[]> = {},
  ) {
    // Register handlers provided during initialization.
    for (const [eventType, handlerOrList] of Object.entries(initialHandlers)) {
      const list = Array.isArray(handlerOrList)
        ? handlerOrList
        : [handlerOrList];
      for (const handler of list) {
        this.register(eventType, handler);
      }
    }
  }

  // Registers a handler for a specific event type.
  public register(
    eventType: OutboxEventType,
    handler: OutboxEventHandler,
  ): this {
    const key = eventType.trim();
    if (!key) {
      throw new Error("Cannot register an outbox handler with an empty eventType.");
    }

    const existing = this.handlers.get(key) ?? [];
    existing.push(handler);
    this.handlers.set(key, existing);
    return this;
  }

  // Finds and executes all handlers registered for the event.
  public async dispatch(event: OutboxEvent): Promise<void> {
    const registered = this.handlers.get(event.eventType);
    if (!registered || registered.length === 0) {
      throw new NonRetryableOutboxEventError(
        `No outbox handler registered for event type "${event.eventType}".`,
      );
    }

    await Promise.all(registered.map((handler) => handler(event)));
  }
}

// Defines the queue dependencies required by the default dispatcher.
export interface DefaultOutboxDispatcherDeps {
  researchWorkflowQueue: Pick<ResearchWorkflowQueuePort, "enqueue">;
  sessionNamingQueue: Pick<SessionNamingQueuePort, "enqueue">;
}

/**
 * Creates the default dispatcher and connects outbox events
 * to their respective BullMQ queue producers.
 */
export function createDefaultOutboxDispatcher(
  deps: DefaultOutboxDispatcherDeps,
): OutboxEventDispatcher {
  const dispatcher = new OutboxEventDispatcher();

  // Route research requests to the research workflow queue.
  dispatcher.register(OUTBOX_EVENT_TYPES.RESEARCH_REQUESTED, async (event) => {
    const payload = parseResearchRequestedPayload(event.payload);
    await deps.researchWorkflowQueue.enqueue(payload);
  });

  // Shared handler for session naming events.
  const enqueueSessionNaming = async (event: OutboxEvent) => {
    const payload = parseSessionNamingPayload(event.payload, event.eventType);
    await deps.sessionNamingQueue.enqueue(payload);
  };

  // Route session creation and naming requests to the naming queue.
  dispatcher.register(
    OUTBOX_EVENT_TYPES.RESEARCH_SESSION_CREATED,
    enqueueSessionNaming,
  );
  dispatcher.register(
    OUTBOX_EVENT_TYPES.SESSION_NAMING_REQUESTED,
    enqueueSessionNaming,
  );

  return dispatcher;
}
