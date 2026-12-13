import dotenv from "dotenv";
import { createClient } from "redis";

// Load environment variables based on the current environment.
dotenv.config({
  path:
    process.env.NODE_ENV === "production" ? ".env.production" : ".env",
});

// Derive the Redis client type directly from the Redis SDK.
type AppRedisClient = ReturnType<typeof createClient>;

// Cache the Redis client to maintain a shared connection instance.
let cachedClient: AppRedisClient | undefined;

/**
 * Lazily returns the shared Redis client so importing config modules
 * does not eagerly set up client state when another cache adapter is active.
 */
export function getRedisClient(): AppRedisClient {
  // Create the Redis client only when it is requested for the first time.
  if (!cachedClient) {
    cachedClient = createClient({
      url: process.env.REDIS_URI, // Redis connection URL from environment variables.
    });

    // Listen for Redis connection and runtime errors.
    cachedClient.on("error", (err: Error) =>
      console.log("Redis Client Error", err),
    );
  }

  // Reuse the existing client instead of creating multiple instances.
  return cachedClient;
}

// Establishes the Redis connection during application initialization.
export const redisConnection = async (): Promise<void> => {
  await getRedisClient().connect();
  console.log("Redis connected successfully!");
};