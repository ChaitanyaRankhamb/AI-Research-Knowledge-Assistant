import { userRepo } from "../../../database";
import type { UserRepository } from "../../../entities/user/userRepo";
import { AppError } from "../../../Error/appError";
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  type JwtPayload,
} from "../../../utils/jwt.utils";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  tokenStoreProvider,
  type TokenStorePort,
} from "../../token-store";

/**
 * Handles token refresh logic using the injected UserRepository and TokenStorePort.
 */
export const refreshService = async (
  refreshToken: string,
  deps: {
    users?: Pick<UserRepository, "findUserById">;
    tokenStore?: Pick<TokenStorePort, "getRefreshToken" | "saveRefreshToken">;
  } = {},
) => {
  const users = deps.users ?? userRepo;
  const tokenStore = deps.tokenStore ?? tokenStoreProvider;

  let decoded: JwtPayload;
  try {
    decoded = verifyRefreshToken(refreshToken);
  } catch {
    throw new AppError("Invalid refresh token", 401);
  }

  const user = await users.findUserById(decoded.userId);
  const storedToken = await tokenStore.getRefreshToken(decoded.userId);
  if (!user || storedToken !== refreshToken) {
    throw new AppError("Invalid or expired refresh token", 401);
  }

  const accessToken = generateAccessToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });
  const newRefreshToken = generateRefreshToken({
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
