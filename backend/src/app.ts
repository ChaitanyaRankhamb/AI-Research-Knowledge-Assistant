
import express, { Request, Response, NextFunction } from "express";
import cookieParser from "cookie-parser";
import researchQueryRouter from "./modules/research-query/route";
import { parseApiError } from "./utils/api-error-handler";
import { failureResponse } from "./utils/api-response";
import userRouter from "./modules/user/user.routes";
import verifyRouter from "./modules/verify/verify.route";
import checkUsernameRouter from "./modules/checkUsername/checkUsername.route";
import redisClient, { redisConnection } from "./config/redis.connection";
import { connectDatabase, disconnectDatabase } from "./database";
import cors from "cors";
import passport from "./config/passport.config";
import { errorHandler } from "./middlewares/errorHandling.middleware";
import { objectStorageProvider } from "./modules/research-query/object-storage";
import researchSessionNameRouter from "./modules/research-session-name/route";
import researchSessionRouter from "./modules/research-session/research-session.route";
import researchExecutionRouter from "./modules/research-execution/route";
import { closeResearchWorkflowQueue } from "./queues/research-workflow.queue";
import { closeSessionNamingQueue } from "./queues/session-naming.queue";

const app = express();

// Establish connections with all required external services before starting the server.
await connectDatabase();
await redisConnection();
await objectStorageProvider.initialize();

// Configure CORS to allow requests from the frontend with credentials (cookies).
const frontendOrigin = process.env.FRONTEND_URL
  ? new URL(process.env.FRONTEND_URL).origin
  : undefined;

const corsOptions = {
  origin: [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    frontendOrigin,
  ].filter((origin): origin is string => Boolean(origin)),
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
  credentials: true,
};

app.use(cors(corsOptions));

// Log incoming requests for debugging and request monitoring.
// app.use((req, res, next) => {
//   console.log("REQUEST RECEIVED:", req.method, req.url);
//   next();
// });

// Parse cookies, JSON payloads, and URL-encoded request bodies.
app.use(cookieParser());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Initialize Passport for authentication strategies.
app.use(passport.initialize());

// Health-check endpoint to verify that the backend server is running.
app.get("/", (req, res) => {
  res.send("Hello, from AI Research & Knowledge Assistant!");
});

// Register application routes.
app.use("/auth", userRouter);
app.use("/verify", verifyRouter);
app.use("/check-username", checkUsernameRouter);
app.use("/api", researchQueryRouter);
app.use("/api", researchSessionNameRouter);
app.use("/api/research-sessions", researchSessionRouter);
app.use("/api/research-executions", researchExecutionRouter);

// Global error handler to standardize unexpected API errors.
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  const parsed = parseApiError(err, "ExpressGlobalErrorHandler");

  console.error("\n[Express Global Error Handler]:", {
    method: req.method,
    url: req.url,
    service: parsed.service,
    statusCode: parsed.statusCode,
    message: parsed.message,
    stack: err instanceof Error ? err.stack : undefined,
  });

  return failureResponse(res, parsed.message, parsed.statusCode, {
    service: parsed.service,
    statusCode: parsed.statusCode,
    isRateLimit: parsed.isRateLimit,
    details: parsed.details || (err instanceof Error ? err.message : String(err)),
  });
});

// Handle application-specific errors that reach this middleware.
app.use(errorHandler);

// Start accepting incoming HTTP requests.
const server = app.listen(8000, () => {
  console.log("Server is running on port 8000");
});

// Configure timeouts to support long-running LLM workflows and prevent premature connection closure.
server.setTimeout(300000); // Maximum request timeout: 5 minutes.
server.keepAliveTimeout = 65000; // Keep idle connections alive for 65 seconds.
server.headersTimeout = 66000; // Allow 66 seconds to receive request headers.

// Gracefully shut down the server and release external service connections.
const shutdown = async () => {
  server.close();

  // Close background queues before disconnecting their dependencies.
  await Promise.all([
    closeResearchWorkflowQueue(),
    closeSessionNamingQueue(),
  ]);

  // Close Redis and database connections.
  if (redisClient.isOpen) await redisClient.quit();
  await disconnectDatabase();
};

// Handle termination signals from the operating system or container.
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

// Log unhandled promise rejections without silently ignoring them.
process.on("unhandledRejection", (reason: unknown) => {
  console.error("[Process] Unhandled Promise Rejection:", reason);
});

// Log uncaught exceptions for debugging unexpected runtime errors.
process.on("uncaughtException", (error: Error) => {
  console.error("[Process] Uncaught Exception:", error);
});

export default app;
