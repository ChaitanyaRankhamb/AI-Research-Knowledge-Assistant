// Import concrete BullMQ worker adapter implementations.
import {
  bullMqWorkerRunnerAdapter,
  BullMqWorkerRunnerAdapter,
} from "./bullmq-worker-runner.adapter";

// Import queue contracts, job types, and worker abstractions.
import type {
  JobContext,
  JobWorkerRegistration,
  JobWorkerRunnerPort,
  JobWorkerRuntime,
  ResearchWorkflowJobData,
  ResearchWorkflowPhase,
  ResearchWorkflowQueuePort,
  SessionNamingJobData,
  SessionNamingQueuePort,
} from "./job-queue.port";
import { NonRetryableJobError } from "./job-queue.port";

// Import research workflow queue implementations and queue name.
import {
  bullMqResearchWorkflowQueueAdapter,
  BullMqResearchWorkflowQueueAdapter,
  RESEARCH_WORKFLOW_QUEUE_NAME,
} from "./research-workflow.queue";

// Import session naming queue implementations and queue name.
import {
  bullMqSessionNamingQueueAdapter,
  BullMqSessionNamingQueueAdapter,
  SESSION_NAMING_QUEUE_NAME,
} from "./session-naming.queue";

// Re-export concrete adapters, instances, and shared error class.
export {
  bullMqResearchWorkflowQueueAdapter,
  BullMqResearchWorkflowQueueAdapter,
  bullMqSessionNamingQueueAdapter,
  BullMqSessionNamingQueueAdapter,
  bullMqWorkerRunnerAdapter,
  BullMqWorkerRunnerAdapter,
  NonRetryableJobError,
  RESEARCH_WORKFLOW_QUEUE_NAME,
  SESSION_NAMING_QUEUE_NAME,
};

// Re-export queue contracts and shared job-related types.
export type {
  JobContext,
  JobWorkerRegistration,
  JobWorkerRunnerPort,
  JobWorkerRuntime,
  ResearchWorkflowJobData,
  ResearchWorkflowPhase,
  ResearchWorkflowQueuePort,
  SessionNamingJobData,
  SessionNamingQueuePort,
};

// Composition boundary: bind active queue and worker adapters in one place.
// Application services depend on ports rather than concrete BullMQ implementations.
export const researchWorkflowQueue: ResearchWorkflowQueuePort =
  bullMqResearchWorkflowQueueAdapter;

export const sessionNamingQueue: SessionNamingQueuePort =
  bullMqSessionNamingQueueAdapter;

export const jobWorkerRunner: JobWorkerRunnerPort = bullMqWorkerRunnerAdapter;

/**
 * Closes all bound job queues gracefully during server shutdown.
 */
export async function closeQueues(): Promise<void> {
  // Close both queues concurrently to avoid sequential shutdown delays.
  await Promise.all([
    researchWorkflowQueue.close(),
    sessionNamingQueue.close(),
  ]);
}