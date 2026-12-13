import { getRedisClient, redisConnection } from "../../config/redis.connection";
import { AppError } from "../../Error/appError";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  type TokenStorePort,
} from "./token-store.port";

// Defines the minimum Redis client operations required by this adapter.
export interface RedisTokenClient {
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  quit(): Promise<unknown>;
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options?: { EX?: number },
  ): Promise<unknown>;
  del(key: string): Promise<number>;
}

/**
 * Redis implementation of TokenStorePort.
 * Encapsulates key prefixes (`refresh:`, `blacklist:`), TTL flags, and Redis errors.
 */
export class RedisTokenStoreAdapter implements TokenStorePort {
  public readonly providerName = "Redis";

  // Resolves the Redis client without directly exposing Redis to application services.
  private readonly clientProvider: () => RedisTokenClient;

  // Optional function responsible for establishing the Redis connection.
  private readonly connectFn?: () => Promise<void>;

  constructor(
    deps: {
      client?: RedisTokenClient;
      connect?: () => Promise<void>;
    } = {},
  ) {
    // Uses an injected client for testing or the shared configured Redis client.
    this.clientProvider = deps.client
      ? () => deps.client!
      : (getRedisClient as () => RedisTokenClient);

    // Uses an injected connection function or the default Redis connection.
    this.connectFn = deps.connect ?? (deps.client ? undefined : redisConnection);
  }

  // Establishes the Redis connection if it is not already handled by connectFn.
  public async connect(): Promise<void> {
    if (this.connectFn) {
      await this.connectFn();
      return;
    }

    const client = this.clientProvider();

    // Avoid opening an already active Redis connection.
    if (!client.isOpen) {
      await client.connect();
    }
  }

  // Closes the Redis connection when it is currently open.
  public async disconnect(): Promise<void> {
    const client = this.clientProvider();

    if (client.isOpen) {
      await client.quit();
    }
  }

  // Stores a user's refresh token with an expiration time (default: 7 days).
  public async saveRefreshToken(
    userId: string,
    refreshToken: string,
    ttlSeconds: number = REFRESH_TOKEN_TTL_SECONDS,
  ): Promise<void> {
    try {
      // Store refresh tokens using a user-specific Redis key and TTL.
      await this.clientProvider().set(`refresh:${userId}`, refreshToken, {
        EX: ttlSeconds,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[${this.providerName}] Storage error:`, error);

      // Handle Redis authentication failures separately.
      if (message.includes("NOAUTH")) {
        throw new AppError(
          `Internal Server Error: Cache authentication failed. Please check ${this.providerName} configuration.`,
          500,
        );
      }

      // Convert Redis errors into application-level errors.
      throw new AppError("Failed to initialize session. Please try again.", 500);
    }
  }

  // Retrieves the refresh token associated with a user's Redis key.
  public async getRefreshToken(userId: string): Promise<string | null> {
    return this.clientProvider().get(`refresh:${userId}`);
  }

  // Removes the user's refresh token from Redis.
  public async deleteRefreshToken(userId: string): Promise<void> {
    await this.clientProvider().del(`refresh:${userId}`);
  }

  // Checks whether an access token exists in the Redis blacklist.
  public async isAccessTokenBlacklisted(accessToken: string): Promise<boolean> {
    const result = await this.clientProvider().get(`blacklist:${accessToken}`);
    return Boolean(result);
  }
}