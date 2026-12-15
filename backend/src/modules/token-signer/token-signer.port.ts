/**
 * Provider-neutral payload encoded inside access and refresh tokens.
 */
export interface AuthTokenPayload {
  userId: string;
  email: string;
}

/**
 * Port interface decoupling authentication flows from concrete JWT libraries
 * (e.g., jsonwebtoken, jose, PASETO) and eager secret env loading.
 */
export interface TokenSignerPort {
  readonly providerName: string;

  generateAccessToken(payload: AuthTokenPayload): string;
  generateRefreshToken(payload: AuthTokenPayload): string;
  verifyAccessToken(token: string): AuthTokenPayload;
  verifyRefreshToken(token: string): AuthTokenPayload;
}
