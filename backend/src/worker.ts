import dotenv from "dotenv";

dotenv.config({
  path:
    process.env.NODE_ENV === "production"
      ? ".env.production"
      : ".env",
});

import {
  jobWorkerRunner,
  RESEARCH_WORKFLOW_QUEUE_NAME,
  SESSION_NAMING_QUEUE_NAME,
  type JobWorkerRuntime,
} from "./queues";
import { connectDatabase, disconnectDatabase } from "./database";
import { objectStorageProvider } from "./modules/research-query/object-storage";
import { processResearchWorkflow } from "./workers/research-workflow.worker";
import { processSessionNaming } from "./workers/session-naming.worker";

let isShuttingDown = false;
let workerRuntime: JobWorkerRuntime | null = null;

const shutdownWorkers = async (reason: string, exitCode = 0) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`${reason}: shutting down queue workers...`);

  if (workerRuntime) {
    try {
      await workerRuntime.close();
    } catch {
      exitCode = 1;
    }
  }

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

    workerRuntime = await jobWorkerRunner.startWorkers([
      {
        queueName: RESEARCH_WORKFLOW_QUEUE_NAME,
        concurrency: 2,
        process: processResearchWorkflow,
      },
      {
        queueName: SESSION_NAMING_QUEUE_NAME,
        concurrency: 5,
        process: processSessionNaming,
      },
    ]);

    if (isShuttingDown) {
      await workerRuntime.close();
    }
  } catch (error: unknown) {
    console.error("Failed to start worker process:", error);
    await shutdownWorkers("Worker startup failed", 1);
  }
};

void startWorkers();
