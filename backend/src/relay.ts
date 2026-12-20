
import dotenv from "dotenv";

// Load environment variables from the appropriate environment file.
// Production uses .env.production; other environments use .env.
dotenv.config({
  path: process.env.NODE_ENV === "production" ? ".env.production" : ".env",
});

import { connectDatabase, disconnectDatabase } from "./database";
import { outboxRelayService } from "./outbox";
import { closeQueues } from "./queues";

// Tracks whether the shutdown process has already started.
// Prevents multiple shutdown operations from running simultaneously.
let isShuttingDown = false;

// Gracefully shuts down the Outbox Relay application.
//
// Shutdown sequence:
// 1. Stop the outbox relay and its background processing.
// 2. Close BullMQ queues and their Redis connections.
// 3. Disconnect from MongoDB.
// 4. Set the process exit code.
//
// The reason parameter identifies why shutdown was triggered.
// The exitCode indicates whether the process terminated successfully.
const shutdownRelay = async (reason: string, exitCode = 0) => {

  // Prevent duplicate shutdown execution when multiple signals or errors occur.
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`${reason}: shutting down outbox relay...`);

  // Stop the outbox relay first.
  // This allows it to stop accepting new work and clean up its
  // background tasks, timers, and MongoDB Change Stream.
  try {
    await outboxRelayService.stop();
  } catch (error: unknown) {
    console.error("Failed to stop outbox relay cleanly:", error);
    exitCode = 1;
  }

  // Close BullMQ queues and release their associated Redis connections.
  // This prevents the application from leaving queue resources open.
  try {
    await closeQueues();
  } catch (error: unknown) {
    console.error("Failed to close queues cleanly:", error);
    exitCode = 1;
  }

  // Disconnect from MongoDB after stopping components that depend on it.
  // This ensures database connections are released during shutdown.
  try {
    await disconnectDatabase();
  } catch (error: unknown) {
    console.error("Failed to disconnect from database:", error);
    exitCode = 1;
  }

  // Log the completion of the graceful shutdown.
  console.log("Outbox relay shut down.");

  // Set the exit code without immediately terminating the process.
  // Node.js will exit naturally when no active handles remain.
  process.exitCode = exitCode;
};

// Handle uncaught exceptions.
// These are synchronous errors that were not caught by application code.
// Log the error and initiate graceful shutdown with a failure exit code.
process.on("uncaughtException", (error) => {
  console.error("Uncaught exception in outbox relay:", error);
  void shutdownRelay("Uncaught exception", 1);
});

// Handle unhandled Promise rejections.
// This occurs when a Promise rejects without an appropriate catch handler.
// Log the rejection details and initiate graceful shutdown.
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled rejection in outbox relay:", { promise, reason });
  void shutdownRelay("Unhandled rejection", 1);
});

// Handle SIGINT, typically generated when the user presses Ctrl+C.
// Use once() so the handler is registered for only one invocation.
process.once("SIGINT", () => void shutdownRelay("SIGINT"));

// Handle SIGTERM, commonly sent by Docker or an orchestration platform
// when the application container or process is asked to terminate.
process.once("SIGTERM", () => void shutdownRelay("SIGTERM"));

// Initializes and starts the Outbox Relay application.
const startRelay = async () => {
  try {
    // Establish a connection with MongoDB before starting the relay.
    // The relay requires MongoDB to read and claim outbox events.
    await connectDatabase();

    console.log("Database connected for Outbox Relay");

    // If a shutdown signal arrived while the database was connecting,
    // do not start the relay after the connection completes.
    if (isShuttingDown) return;

    // Start the outbox relay service.
    // This typically initializes the Change Stream and polling mechanism
    // responsible for detecting and publishing pending outbox events.
    await outboxRelayService.start();

  } catch (error: unknown) {
    // Handle database connection failures or relay startup errors.
    console.error("Failed to start outbox relay:", error);

    // Clean up any resources initialized before the startup failure.
    await shutdownRelay("Relay startup failed", 1);
  }
};

// Start the application without blocking the module's top-level execution.
void startRelay();
