/**
 * Error thrown by a worker handler when a job failure is terminal and must not
 * be retried by the underlying queue broker.
 */
export class NonRetryableJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableJobError";
  }
}

/**
 * Broker-agnostic job execution metadata passed into worker processors.
 */
export interface JobContext<TPayload> {
  payload: TPayload;
  /** 1-based attempt counter for the current execution. */
  attemptNumber: number;
  /** Maximum attempts allowed before the job reaches a terminal failure. */
  maxAttempts: number;
  jobId?: string;
  /** Time spent waiting in the queue broker before worker execution began (ms). */
  queueWaitMs?: number;
}

/**
 * Supported phases of the asynchronous research workflow queue.
 */
export type ResearchWorkflowPhase = "plan" | "replan" | "execute";

/**
 * Payload dispatched to run or resume a research workflow execution.
 */
export interface ResearchWorkflowJobData {
  executionId: string;
  phase: ResearchWorkflowPhase;
  retryCount: number;
}

/**
 * Port interface decoupling research orchestration from specific workflow queue brokers.
 */
export interface ResearchWorkflowQueuePort {
  readonly providerName: string;
  enqueue(data: ResearchWorkflowJobData): Promise<void>;
  close(): Promise<void>;
}

/**
 * Payload dispatched to generate a concise title for a research session.
 */
export interface SessionNamingJobData {
  sessionId: string;
  userId: string;
}

/**
 * Port interface decoupling session naming and cleanup from specific queue brokers.
 */
export interface SessionNamingQueuePort {
  readonly providerName: string;
  enqueue(data: SessionNamingJobData): Promise<void>;
  /** Returns true when a naming job is actively queued or running in the broker. */
  isJobInFlight(sessionId: string): Promise<boolean>;
  /** Removes a queued naming job; returns false if the job is currently active. */
  removeJob(sessionId: string): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * Queue-agnostic registration specification for a background worker processor.
 * Uses method syntax on `process` so typed registrations compose in heterogeneous lists.
 */
export interface JobWorkerRegistration<TPayload = unknown> {
  queueName: string;
  concurrency: number;
  process(job: JobContext<TPayload>): Promise<void>;
}

/**
 * Handle for a running set of background workers that can be shut down gracefully.
 */
export interface JobWorkerRuntime {
  close(): Promise<void>;
}

/**
 * Port interface decoupling worker process startup/shutdown from specific queue runtimes.
 */
export interface JobWorkerRunnerPort {
  readonly providerName: string;
  startWorkers(
    registrations: readonly JobWorkerRegistration<unknown>[],
  ): Promise<JobWorkerRuntime>;
}
