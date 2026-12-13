// Default refresh token validity: 7 days (in seconds).
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Defines a provider-independent contract for refresh token storage
 * and access token revocation checks.
 * Can be implemented using Redis, Valkey, Memcached, or SQL storage.
 */
export interface TokenStorePort {
  readonly providerName: string; // Identifies the active storage provider.

  connect(): Promise<void>; // Establishes a connection to the storage provider.
  disconnect(): Promise<void>; // Closes the storage connection.

  // Stores a user's refresh token with an optional expiration time.
  saveRefreshToken(
    userId: string,
    refreshToken: string,
    ttlSeconds?: number,
  ): Promise<void>;

  // Retrieves the refresh token associated with a user.
  getRefreshToken(userId: string): Promise<string | null>;

  // Removes the stored refresh token for a user.
  deleteRefreshToken(userId: string): Promise<void>;

  // Checks whether an access token has been revoked or blacklisted.
  isAccessTokenBlacklisted(accessToken: string): Promise<boolean>;
}