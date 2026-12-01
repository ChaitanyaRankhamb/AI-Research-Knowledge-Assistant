
import { Queue } from "bullmq";
import { queueConnection } from "../config/bullmq.connection";

export const RESEARCH_WORKFLOW_QUEUE_NAME =
  "research-workflow";

// Define the supported phases of the research workflow.
export type ResearchWorkflowPhase =
  | "plan"
  | "replan"
  | "execute";

// Define the data structure stored in each BullMQ job.
export interface ResearchWorkflowJobData {
  executionId: string;
  phase: ResearchWorkflowPhase;
  retryCount: number;
}

// Maintain a single queue instance to avoid creating multiple queues.
let queue:
  | Queue<ResearchWorkflowJobData>
  | undefined;

export function getResearchWorkflowQueue() {
  // Initialize the queue only when it is accessed for the first time.
  if (!queue) {
    queue = new Queue<ResearchWorkflowJobData>(
      RESEARCH_WORKFLOW_QUEUE_NAME,
      {
        // Configure the Redis connection used by BullMQ.
        connection: queueConnection,

        // Define default retry and job-cleanup policies.
        defaultJobOptions: {
          // Allow each job up to four processing attempts.
          attempts: 4,

          // Increase the delay between retries exponentially.
          backoff: {
            type: "exponential",
            delay: 60000,
          },

          // Remove completed jobs after 24 hours or when the count exceeds 1000.
          removeOnComplete: {
            age: 24 * 60 * 60,
            count: 1000,
          },

          // Retain failed jobs for up to seven days for debugging.
          removeOnFail: {
            age: 7 * 24 * 60 * 60,
            count: 1000,
          },
        },
      },
    );
  }

  return queue;
}

export async function enqueueResearchWorkflow(
  data: ResearchWorkflowJobData,
): Promise<void> {
  // Add a research workflow job to the queue.
  await getResearchWorkflowQueue().add(
    data.phase,
    data,
    {
      // Generate a unique job ID using execution, phase, and retry count.
      // This prevents duplicate additions with the same ID while the job is retained.
      jobId: `research-${data.executionId}-${data.phase}-${data.retryCount}`,
    },
  );
}

export async function closeResearchWorkflowQueue(): Promise<void> {
  // Store the current queue instance before resetting the reference.
  const currentQueue = queue;

  // Reset the reference so a new queue can be initialized if needed.
  queue = undefined;

  // Close the queue gracefully and release its resources.
  if (currentQueue) {
    await currentQueue.close();
  }
}
