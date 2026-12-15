import { User } from "../../../entities/user/user";
import {
  tokenSignerProvider,
  type TokenSignerPort,
} from "../../token-signer";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  tokenStoreProvider,
  type TokenStorePort,
} from "../../token-store";

export type GoogleLoginTokenSigner = Pick<
  TokenSignerPort,
  "generateAccessToken" | "generateRefreshToken"
>;

/**
 * Handles token generation and refresh token persistence after Google OAuth login.
 */
export const handleGoogleLoginService = async (
  user: User,
  deps: {
    tokenStore?: Pick<TokenStorePort, "saveRefreshToken">;
    tokenSigner?: GoogleLoginTokenSigner;
  } = {},
) => {
  const tokenStore = deps.tokenStore ?? tokenStoreProvider;
  const tokenSigner = deps.tokenSigner ?? tokenSignerProvider;

  // Generate access token (short-lived) and refresh token (7 days).
  const accessToken = tokenSigner.generateAccessToken({
    userId: user.id.toString(),
    email: user.getEmail(),
  });
  const refreshToken = tokenSigner.generateRefreshToken({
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
