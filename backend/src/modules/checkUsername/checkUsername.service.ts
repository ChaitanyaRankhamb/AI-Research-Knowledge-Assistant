import { userRepo } from "../../database";
import type { UserRepository } from "../../entities/user/userRepo";

/**
 * Service to check if a username is available.
 * @param username - The username to check.
 * @returns boolean - true if available, false if already taken.
 */
export const checkUsernameService = async (
  username: string,
  deps: { users: Pick<UserRepository, "findUserByUsername"> } = {
    users: userRepo,
  },
): Promise<boolean> => {
  const user = await deps.users.findUserByUsername(username);
  // If no user is found, the username is available.
  return !user;
};
