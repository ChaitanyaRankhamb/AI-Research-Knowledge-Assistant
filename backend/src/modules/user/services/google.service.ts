import { User } from "../../../entities/user/user";
import {
  generateAccessToken,
  generateRefreshToken,
} from "../../../utils/jwt.utils";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  tokenStoreProvider,
  type TokenStorePort,
} from "../../token-store";

/**
 * Handles token generation and refresh token persistence after Google OAuth login.
 */
export const handleGoogleLoginService = async (
  user: User,
  deps: {
    tokenStore?: Pick<TokenStorePort, "saveRefreshToken">;
  } = {},
) => {
  const tokenStore = deps.tokenStore ?? tokenStoreProvider;

  // Generate access token (short-lived) and refresh token (7 days).
  const accessToken = generateAccessToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });
  const refreshToken = generateRefreshToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });

  // Persist the refresh token through the injected TokenStorePort.
  await tokenStore.saveRefreshToken(
    user.id.toString(),
    refreshToken,
    REFRESH_TOKEN_TTL_SECONDS,
  );

  return { accessToken, refreshToken };
};
