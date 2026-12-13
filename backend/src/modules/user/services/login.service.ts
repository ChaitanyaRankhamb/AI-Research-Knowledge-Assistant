import { userRepo } from "../../../database";
import type { UserRepository } from "../../../entities/user/userRepo";
import { AppError } from "../../../Error/appError";
import {
  generateAccessToken,
  generateRefreshToken,
} from "../../../utils/jwt.utils";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  tokenStoreProvider,
  type TokenStorePort,
} from "../../token-store";

export const loginService = async (
  email: string,
  deps: {
    users?: Pick<UserRepository, "findUserByEmail">;
    tokenStore?: Pick<TokenStorePort, "saveRefreshToken">;
  } = {},
) => {
  const users = deps.users ?? userRepo;
  const tokenStore = deps.tokenStore ?? tokenStoreProvider;

  const user = await users.findUserByEmail(email);
  if (!user) {
    throw new AppError("User not found with this email", 401);
  }

  // Generate access and refresh tokens.
  const accessToken = generateAccessToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });
  const refreshToken = generateRefreshToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });

  // Persist the refresh token via the injected TokenStorePort.
  await tokenStore.saveRefreshToken(
    user.id.toString(),
    refreshToken,
    REFRESH_TOKEN_TTL_SECONDS,
  );

  return { user, accessToken, refreshToken };
};
