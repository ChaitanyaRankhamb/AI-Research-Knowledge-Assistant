import { userRepo } from "../../../database";
import type { UserRepository } from "../../../entities/user/userRepo";
import { tokenStoreProvider, type TokenStorePort } from "../../token-store";

/**
 * Handles user logout logic by clearing the active refresh token from TokenStorePort.
 */
export const logoutService = async (
  userId: string,
  deps: {
    users?: Pick<UserRepository, "findUserById">;
    tokenStore?: Pick<TokenStorePort, "deleteRefreshToken">;
  } = {},
) => {
  const users = deps.users ?? userRepo;
  const tokenStore = deps.tokenStore ?? tokenStoreProvider;

  const user = await users.findUserById(userId);
  if (user) {
    await tokenStore.deleteRefreshToken(user.id.toString());
  }
};
