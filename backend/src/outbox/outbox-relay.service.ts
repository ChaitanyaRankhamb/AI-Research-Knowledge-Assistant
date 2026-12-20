
import { randomUUID } from "node:crypto";
import type { OutboxChangeStreamHandle } from "../database";
import type { OutboxEvent } from "../entities/outbox/outboxEvent";
import type { IOutboxEventRepository } from "../entities/outbox/outboxEventRepo";
import {
  NonRetryableOutboxEventError,
  type OutboxDispatcherPort,
} from "./outbox-dispatcher.port";

// Select only the repository methods needed by the relay.
export type OutboxRelayRepo = Pick<
  IOutboxEventRepository,
  "claimByEventId" | "claimNextBatch" | "markPublished" | "markFailedAttempt"
>;

// Defines how the MongoDB Change Stream is started.
export type OutboxChangeStreamStarter = (
  onInsertEventId: (eventId: string) => void,
  onError: (error: unknown) => void,
) => Promise<OutboxChangeStreamHandle> | OutboxChangeStreamHandle;

// Configuration options for the relay service.
export interface OutboxRelayServiceOptions {
  relayId?: string;
  pollIntervalMs?: number;
  batchSize?: number;
  maxBatchesPerSweep?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  outboxRepo: OutboxRelayRepo;
  dispatcher: OutboxDispatcherPort;
  startChangeStream?: OutboxChangeStreamStarter | null;
}

/**
 * Publishes outbox events to downstream queues using Change Streams
 * and periodic polling as a fallback.
 */
export class OutboxRelayService {
  private readonly relayId: string;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly maxBatchesPerSweep: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly outboxRepo: OutboxRelayRepo;
  private readonly dispatcher: OutboxDispatcherPort;
  private readonly startChangeStream: OutboxChangeStreamStarter | null;

  private isRunning = false;
  private isStopping = false;

  // Manages the next polling timer.
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  // Holds the MongoDB Change Stream connection.
  private changeStreamHandle: OutboxChangeStreamHandle | null = null;

  // Prevents multiple polling sweeps from running simultaneously.
  private activeSweepPromise: Promise<number> | null = null;

  // Tracks events currently being processed by this relay.
  private readonly inFlightEventIds = new Set<string>();

  // Tracks background tasks so shutdown can wait for them.
  private readonly inFlightTasks = new Set<Promise<void>>();

  constructor(options: OutboxRelayServiceOptions) {
    this.relayId = options.relayId?.trim() || `outbox-relay-${randomUUID()}`;
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.batchSize = options.batchSize ?? 20;
    this.maxBatchesPerSweep = options.maxBatchesPerSweep ?? 5;
    this.baseBackoffMs = options.baseBackoffMs ?? 2000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.outboxRepo = options.outboxRepo;
    this.dispatcher = options.dispatcher;
    this.startChangeStream = options.startChangeStream ?? null;
  }

  // Starts Change Stream and runs the first polling sweep.
  public async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    this.isStopping = false;

    // Listen for newly inserted outbox events.
    if (this.startChangeStream) {
      try {
        this.changeStreamHandle = await this.startChangeStream(
          (eventId) => {
            this.trackTask(this.handleInsertNotification(eventId));
          },
          (error) => {
            // Polling continues even if Change Stream fails.
            console.warn(
              "[OutboxRelay] Change stream error (polling sweeper remains active):",
              error,
            );
          },
        );
        console.log("[OutboxRelay] Listening to OutboxEvents change stream.");
      } catch (error: unknown) {
        console.warn(
          "[OutboxRelay] Failed to open change stream; falling back to polling sweeper:",
          error,
        );
      }
    }

    // Process existing events immediately after startup.
    await this.sweepOnce();

    // Schedule future polling sweeps.
    this.scheduleNextSweep();
  }

  // Stops the relay and releases its resources gracefully.
  public async stop(): Promise<void> {
    if (!this.isRunning && !this.isStopping) return;
    this.isStopping = true;
    this.isRunning = false;

    // Cancel the next scheduled polling sweep.
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }

    // Close the MongoDB Change Stream.
    if (this.changeStreamHandle) {
      try {
        await this.changeStreamHandle.close();
      } catch (error: unknown) {
        console.error("[OutboxRelay] Error closing change stream:", error);
      }
      this.changeStreamHandle = null;
    }

    // Wait for the active polling sweep to finish.
    if (this.activeSweepPromise) {
      await this.activeSweepPromise;
    }

    // Wait for all background tasks to complete.
    if (this.inFlightTasks.size > 0) {
      await Promise.allSettled([...this.inFlightTasks]);
    }
  }

  // Handles a new event notification from MongoDB Change Stream.
  public async handleInsertNotification(eventId: string): Promise<boolean> {
    if (this.isStopping || !eventId.trim()) return false;
    if (this.inFlightEventIds.has(eventId)) return false;

    // Atomically claim the event before processing it.
    const claimed = await this.outboxRepo.claimByEventId(eventId, this.relayId);
    if (!claimed) return false;

    await this.processClaimedEvent(claimed);
    return true;
  }

  // Claims and dispatches ready events in batches.
  public async sweepOnce(): Promise<number> {
    if (this.activeSweepPromise) {
      return this.activeSweepPromise;
    }

    const sweep = (async () => {
      let totalProcessed = 0;

      for (let batchIdx = 0; batchIdx < this.maxBatchesPerSweep; batchIdx += 1) {
        if (this.isStopping) break;

        // Atomically claim the next batch of ready events.
        const batch = await this.outboxRepo.claimNextBatch(
          this.relayId,
          this.batchSize,
        );
        if (batch.length === 0) break;

        totalProcessed += batch.length;

        // Process all events in the batch concurrently.
        await Promise.allSettled(
          batch.map((event) => this.processClaimedEvent(event)),
        );

        if (batch.length < this.batchSize) break;
      }

      return totalProcessed;
    })();

    this.activeSweepPromise = sweep;
    try {
      return await sweep;
    } finally {
      if (this.activeSweepPromise === sweep) {
        this.activeSweepPromise = null;
      }
    }
  }

  // Schedules the next polling sweep.
  private scheduleNextSweep(): void {
    if (!this.isRunning || this.isStopping) return;

    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (!this.isRunning || this.isStopping) return;

      const sweepTask = this.sweepOnce()
        .catch((error: unknown) => {
          console.error("[OutboxRelay] Polling sweep failed:", error);
        })
        .finally(() => {
          this.scheduleNextSweep();
        });

      this.trackTask(sweepTask);
    }, this.pollIntervalMs);
  }

  // Tracks background tasks and handles their errors.
  private trackTask(task: Promise<unknown>): void {
    const wrapped = task.then(
      () => undefined,
      (error: unknown) => {
        console.error("[OutboxRelay] Background dispatch task failed:", error);
      },
    );
    this.inFlightTasks.add(wrapped);
    void wrapped.finally(() => {
      this.inFlightTasks.delete(wrapped);
    });
  }

  // Dispatches a claimed event and updates its status.
  private async processClaimedEvent(event: OutboxEvent): Promise<void> {
    this.inFlightEventIds.add(event.eventId);

    try {
      // Send the event to its appropriate handler or queue.
      await this.dispatcher.dispatch(event);

      // Mark the event as published after successful dispatch.
      await this.outboxRepo.markPublished(event.eventId, this.relayId);
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      // Permanently fail events that should not be retried.
      if (error instanceof NonRetryableOutboxEventError) {
        await this.outboxRepo.markFailedAttempt(
          event.eventId,
          this.relayId,
          errorMessage,
          null,
        );
        console.error(
          `[OutboxRelay] Event "${event.eventId}" (${event.eventType}) failed permanently:`,
          errorMessage,
        );
        return;
      }

      // Calculate exponential backoff for retryable failures.
      const delayMs = Math.min(
        this.maxBackoffMs,
        this.baseBackoffMs * 2 ** Math.max(0, event.attemptCount - 1),
      );

      // Set the next retry time.
      const nextAttemptAt = new Date(Date.now() + delayMs);

      // Retry the event or mark it failed after maximum attempts.
      const nextStatus = await this.outboxRepo.markFailedAttempt(
        event.eventId,
        this.relayId,
        errorMessage,
        nextAttemptAt,
      );

      console.warn(
        `[OutboxRelay] Failed to dispatch event "${event.eventId}" (${event.eventType}), attempt ${event.attemptCount}/${event.maxAttempts} -> ${nextStatus ?? "lease_lost"}:`,
        errorMessage,
      );
    } finally {
      // Remove the event from local processing tracking.
      this.inFlightEventIds.delete(event.eventId);
    }
  }
}
