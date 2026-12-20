import { Job, UnrecoverableError, Worker, type RedisOptions } from "bullmq";
import { queueConnection } from "../config/bullmq.connection";
import {
  NonRetryableJobError,
  type JobWorkerRegistration,
  type JobWorkerRunnerPort,
  type JobWorkerRuntime,
} from "./job-queue.port";

// Represents the minimum BullMQ Worker functionality required by the adapter.
export interface BullMqWorkerLike {
  name: string;
  waitUntilReady(): Promise<unknown>;
  close(): Promise<void>;
  on(event: "completed", listener: (job: { id?: string }) => void): this;
  on(
    event: "failed",
    listener: (job: { id?: string } | undefined, error: Error) => void,
  ): this;
  on(event: "error", listener: (error: Error) => void): this;
}

// Factory abstraction allows injecting real or mock BullMQ workers.
export type BullMqWorkerFactory = (
  queueName: string,
  processor: (job: Job) => Promise<void>,
  options: { connection: RedisOptions; concurrency: number },
) => BullMqWorkerLike;

/**
 * BullMQ implementation of JobWorkerRunnerPort.
 * Bridges BullMQ Worker/Job/UnrecoverableError to queue-agnostic worker processors.
 */
export class BullMqWorkerRunnerAdapter implements JobWorkerRunnerPort {
  public readonly providerName = "BullMQ";
  private readonly connection: RedisOptions;
  private readonly createWorker: BullMqWorkerFactory;

  constructor(
    options: {
      connection?: RedisOptions;
      createWorker?: BullMqWorkerFactory;
    } = {},
  ) {
    // Supports injecting a custom Redis connection and worker factory.
    this.connection = options.connection ?? queueConnection;
    this.createWorker =
      options.createWorker ??
      ((queueName, processor, workerOptions) =>
        new Worker(queueName, processor, workerOptions));
  }

  public async startWorkers(
    registrations: readonly JobWorkerRegistration<unknown>[],
  ): Promise<JobWorkerRuntime> {
    // Create one BullMQ worker for each registered queue processor.
    const workers = registrations.map((registration) => {
      const worker = this.createWorker(
        registration.queueName,
        async (job: Job) => {
          // Calculate the current attempt, configured max attempts, and separate queue wait time.
          const maxAttempts = job.opts?.attempts ?? 1;
          const attemptNumber = (job.attemptsMade ?? 0) + 1;
          const queueWaitMs =
            typeof job.timestamp === "number"
              ? Math.max(
                  0,
                  (typeof job.processedOn === "number"
                    ? job.processedOn
                    : Date.now()) - job.timestamp,
                )
              : undefined;

          try {
            // Pass queue-independent job data to the registered processor.
            await registration.process({
              payload: job.data,
              attemptNumber,
              maxAttempts,
              jobId: job.id,
              ...(queueWaitMs !== undefined ? { queueWaitMs } : {}),
            });
          } catch (error: unknown) {
            // Prevent BullMQ from retrying jobs marked as non-retryable.
            if (error instanceof NonRetryableJobError) {
              throw new UnrecoverableError(error.message);
            }
            throw error;
          }
        },
        {
          connection: this.connection,
          concurrency: registration.concurrency,
        },
      );

      // Log successful job completion.
      worker.on("completed", (job) => {
        console.log(`[Worker:${registration.queueName}] Completed job ${job.id}.`);
      });

      // Log job failures, including the associated error.
      worker.on("failed", (job, error) => {
        console.error(
          `[Worker:${registration.queueName}] Job ${job?.id ?? "unknown"} failed:`,
          error,
        );
      });

      // Handle worker-level errors.
      worker.on("error", (error) => {
        console.error(`[Worker:${registration.queueName}] Worker error:`, error);
      });

      return worker;
    });

    // Wait until every worker successfully connects and becomes ready.
    await Promise.all(workers.map((worker) => worker.waitUntilReady()));

    // Log the queues that are now being consumed.
    workers.forEach((worker) => {
      console.log(`[Worker Process] Listening on queue: ${worker.name}`);
    });

    return {
      close: async () => {
        // Gracefully close all workers and collect individual failures.
        const results = await Promise.allSettled(
          workers.map((worker) => worker.close()),
        );
        const failures = results.filter(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        );

        // Report shutdown failures and propagate the first error.
        if (failures.length > 0) {
          failures.forEach((failure) => {
            console.error("Failed to close a queue worker:", failure.reason);
          });
          throw failures[0].reason;
        }
      },
    };
  }
}

// Default adapter instance used by the application.
export const bullMqWorkerRunnerAdapter = new BullMqWorkerRunnerAdapter();