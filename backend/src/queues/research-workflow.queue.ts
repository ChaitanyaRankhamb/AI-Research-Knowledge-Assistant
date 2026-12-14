import { Queue } from "bullmq";
import { queueConnection } from "../config/bullmq.connection";
import type {
  ResearchWorkflowJobData,
  ResearchWorkflowQueuePort,
} from "./job-queue.port";

// Unique BullMQ queue identifier.
export const RESEARCH_WORKFLOW_QUEUE_NAME = "research-workflow";

// Exposes only the BullMQ Queue methods required by this adapter.
export type BullMqResearchWorkflowQueueLike = Pick<
  Queue<ResearchWorkflowJobData>,
  "add" | "close"
>;

/**
 * BullMQ implementation of ResearchWorkflowQueuePort.
 * Lazily initializes the Redis-backed queue so tests and DI callers do not connect on import.
 */
export class BullMqResearchWorkflowQueueAdapter
  implements ResearchWorkflowQueuePort
{
  public readonly providerName = "BullMQ";
  private queue: BullMqResearchWorkflowQueueLike | undefined;
  private readonly injectedQueue: BullMqResearchWorkflowQueueLike | undefined;

  constructor(options: { queue?: BullMqResearchWorkflowQueueLike } = {}) {
    // Supports injecting a mock or externally managed queue.
    this.injectedQueue = options.queue;
    this.queue = options.queue;
  }

  // Creates the BullMQ queue only when it is first required.
  private getQueue(): BullMqResearchWorkflowQueueLike {
    if (!this.queue) {
      this.queue = new Queue<ResearchWorkflowJobData>(
        RESEARCH_WORKFLOW_QUEUE_NAME,
        {
          connection: queueConnection,
          defaultJobOptions: {
            // Retry failed jobs up to four times with exponential backoff.
            attempts: 4,
            backoff: {
              type: "exponential",
              delay: 60000,
            },
            // Retain completed jobs for 24 hours, up to 1000 jobs.
            removeOnComplete: {
              age: 24 * 60 * 60,
              count: 1000,
            },
            // Retain failed jobs for 7 days, up to 1000 jobs.
            removeOnFail: {
              age: 7 * 24 * 60 * 60,
              count: 1000,
            },
          },
        },
      );
    }

    return this.queue;
  }

  public async enqueue(data: ResearchWorkflowJobData): Promise<void> {
    // Add the workflow phase as the job name and its data as the payload.
    await this.getQueue().add(data.phase, data, {
      // Prevent duplicate job additions while a matching job ID is retained.
      jobId: `research-${data.executionId}-${data.phase}-${data.retryCount}`,
    });
  }

  public async close(): Promise<void> {
    // Capture the current queue before resetting its reference.
    const currentQueue = this.queue;
    if (!this.injectedQueue) {
      this.queue = undefined;
    }

    // Close the queue only if it was initialized.
    if (currentQueue) {
      await currentQueue.close();
    }
  }
}

// Default application-wide research workflow queue adapter.
export const bullMqResearchWorkflowQueueAdapter =
  new BullMqResearchWorkflowQueueAdapter();