import {
  tokenSignerProvider,
  type AuthTokenPayload,
} from "../modules/token-signer";

export type JwtPayload = AuthTokenPayload;

/**
 * Generate Access Token (Short-lived)
 */
export const generateAccessToken = (payload: JwtPayload): string =>
  tokenSignerProvider.generateAccessToken(payload);

/**
 * Generate Refresh Token (Long-lived)
 */
export const generateRefreshToken = (payload: JwtPayload): string =>
  tokenSignerProvider.generateRefreshToken(payload);

/**
 * Verify Access Token
 */
export const verifyAccessToken = (token: string): JwtPayload =>
  tokenSignerProvider.verifyAccessToken(token);

/**
 * Verify Refresh Token
 */
export const verifyRefreshToken = (token: string): JwtPayload =>
  tokenSignerProvider.verifyRefreshToken(token);