import dotenv from "dotenv";

dotenv.config({
  path:
    process.env.NODE_ENV === "production"
      ? ".env.production"
      : ".env",
});

import { Worker } from "bullmq";
import { queueConnection } from "./config/bullmq.connection";
import { connectDatabase, disconnectDatabase } from "./database";
import { objectStorageProvider } from "./modules/research-query/object-storage";
import { RESEARCH_WORKFLOW_QUEUE_NAME } from "./queues/research-workflow.queue";
import type { ResearchWorkflowJobData } from "./queues/research-workflow.queue";
import { SESSION_NAMING_QUEUE_NAME } from "./queues/session-naming.queue";
import type { SessionNamingJobData } from "./queues/session-naming.queue";
import { processResearchWorkflow } from "./workers/research-workflow.worker";
import { processSessionNaming } from "./workers/session-naming.worker";

let isShuttingDown = false;
let workers: Worker[] = [];

const shutdownWorkers = async (reason: string, exitCode = 0) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`${reason}: shutting down queue workers...`);

  const closeResults = await Promise.allSettled(
    workers.map((worker) => worker.close()),
  );

  closeResults.forEach((result) => {
    if (result.status === "rejected") {
      console.error("Failed to close a queue worker:", result.reason);
      exitCode = 1;
    }
  });

  try {
    await disconnectDatabase();
  } catch (error: unknown) {
    console.error("Failed to disconnect from database:", error);
    exitCode = 1;
  }

  console.log("Queue workers shut down.");
  process.exitCode = exitCode;
};

// Fatal process errors are logged and workers are closed before the process exits.
process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", error);
  void shutdownWorkers("Uncaught exception", 1);
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled rejection:", { promise, reason });
  void shutdownWorkers("Unhandled rejection", 1);
});

process.once("SIGINT", () => void shutdownWorkers("SIGINT"));
process.once("SIGTERM", () => void shutdownWorkers("SIGTERM"));

const startWorkers = async () => {
  try {
    await connectDatabase();
    console.log("Database connected for Queue Workers");
    if (isShuttingDown) return;

    await objectStorageProvider.initialize();
    if (isShuttingDown) return;

    const researchWorkflowWorker = new Worker<ResearchWorkflowJobData>(
      RESEARCH_WORKFLOW_QUEUE_NAME,
      processResearchWorkflow,
      {
        connection: queueConnection,
        concurrency: 2,
      },
    );

    const sessionNamingWorker = new Worker<SessionNamingJobData>(
      SESSION_NAMING_QUEUE_NAME,
      processSessionNaming,
      {
        connection: queueConnection,
        concurrency: 5,
      },
    );

    workers = [researchWorkflowWorker, sessionNamingWorker];

    researchWorkflowWorker.on("completed", (job) => {
      console.log(`[ResearchWorkflowWorker] Completed job ${job.id}.`);
    });

    researchWorkflowWorker.on("failed", (job, error) => {
      console.error(
        `[ResearchWorkflowWorker] Job ${job?.id ?? "unknown"} failed:`,
        error,
      );
    });

    researchWorkflowWorker.on("error", (error) => {
      console.error("[ResearchWorkflowWorker] Worker error:", error);
    });

    sessionNamingWorker.on("completed", (job) => {
      console.log(`[SessionNamingWorker] Completed job ${job.id}.`);
    });

    sessionNamingWorker.on("failed", (job, error) => {
      console.error(
        `[SessionNamingWorker] Job ${job?.id ?? "unknown"} failed:`,
        error,
      );
    });

    sessionNamingWorker.on("error", (error) => {
      console.error("[SessionNamingWorker] Worker error:", error);
    });

    await Promise.all(workers.map((worker) => worker.waitUntilReady()));

    console.log(
      `[Worker Process] Research Workflow Worker listening on queue: ${researchWorkflowWorker.name}`,
    );
    console.log(
      `[Worker Process] Session Naming Worker listening on queue: ${sessionNamingWorker.name}`,
    );
  } catch (error: unknown) {
    console.error("Failed to start worker process:", error);
    await shutdownWorkers("Worker startup failed", 1);
  }
};

void startWorkers();
