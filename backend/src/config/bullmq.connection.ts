
import type { RedisOptions } from "bullmq";
import dotenv from "dotenv";

// Load environment variables based on the current environment.
dotenv.config({
  path:
    process.env.NODE_ENV === "production"
      ? ".env.production"
      : ".env",
});

// Read Redis connection details from environment variables with fallback values.
let redisHost = process.env.REDIS_HOST || "localhost";
let redisPort = Number(process.env.REDIS_PORT || 6385);
let redisPassword = process.env.REDIS_PASSWORD || undefined;
let redisUsername = process.env.REDIS_USERNAME || undefined;

// Store TLS configuration when a secure Redis connection is required.
let tls: RedisOptions["tls"];

// Parse REDIS_URI if provided to extract Redis connection details.
if (process.env.REDIS_URI) {
  try {
    const parsed = new URL(process.env.REDIS_URI);

    // Override the default host and port using the Redis URI.
    redisHost = parsed.hostname || redisHost;
    redisPort = parsed.port
      ? Number(parsed.port)
      : redisPort;

    // Extract Redis ACL username and password from the URI.
    redisUsername = parsed.username
      ? decodeURIComponent(parsed.username)
      : redisUsername;

    redisPassword = parsed.password
      ? decodeURIComponent(parsed.password)
      : redisPassword;

    // Enable TLS when using the secure rediss:// protocol.
    if (parsed.protocol === "rediss:") {
      tls = {};
    }
  } catch {
    // Fall back to individual Redis environment variables if the URI is invalid.
    console.warn(
      "[BullMQ Config] Invalid REDIS_URI, using fallback configuration.",
    );
  }
}

// Export Redis connection options shared by BullMQ queues and workers.
export const queueConnection: RedisOptions = {
  host: redisHost,
  port: redisPort,
  username: redisUsername,
  password: redisPassword,
  tls,

  // Disable per-request retry limits, as required by BullMQ workers.
  maxRetriesPerRequest: null,

  // Disable the Redis readiness check to avoid blocking worker startup.
  enableReadyCheck: false,
};
