import { userRepo } from "../../../database";
import type { UserRepository } from "../../../entities/user/userRepo";
import { AppError } from "../../../Error/appError";
import {
  tokenSignerProvider,
  type AuthTokenPayload,
  type TokenSignerPort,
} from "../../token-signer";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  tokenStoreProvider,
  type TokenStorePort,
} from "../../token-store";

export type RefreshTokenSigner = Pick<
  TokenSignerPort,
  "verifyRefreshToken" | "generateAccessToken" | "generateRefreshToken"
>;

/**
 * Handles token refresh logic using the injected UserRepository, TokenStorePort, and TokenSignerPort.
 */
export const refreshService = async (
  refreshToken: string,
  deps: {
    users?: Pick<UserRepository, "findUserById">;
    tokenStore?: Pick<TokenStorePort, "getRefreshToken" | "saveRefreshToken">;
    tokenSigner?: RefreshTokenSigner;
  } = {},
) => {
  const users = deps.users ?? userRepo;
  const tokenStore = deps.tokenStore ?? tokenStoreProvider;
  const tokenSigner = deps.tokenSigner ?? tokenSignerProvider;

  let decoded: AuthTokenPayload;
  try {
    decoded = tokenSigner.verifyRefreshToken(refreshToken);
  } catch {
    throw new AppError("Invalid refresh token", 401);
  }

  const user = await users.findUserById(decoded.userId);
  const storedToken = await tokenStore.getRefreshToken(decoded.userId);
  if (!user || storedToken !== refreshToken) {
    throw new AppError("Invalid or expired refresh token", 401);
  }

  const accessToken = tokenSigner.generateAccessToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });
  const newRefreshToken = tokenSigner.generateRefreshToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });

  await tokenStore.saveRefreshToken(
    user.id.toString(),
    newRefreshToken,
    REFRESH_TOKEN_TTL_SECONDS,
  );

  return { accessToken, refreshToken: newRefreshToken };
};
