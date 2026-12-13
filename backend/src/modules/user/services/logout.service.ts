import { userRepo } from "../../../database";
import type { UserRepository } from "../../../entities/user/userRepo";
import redisClient from "../../../config/redis.connection";
import { UserId } from "../../../entities/user/userId";

/**
 * Handles user logout logic
 * 1. Clears the refresh token from Redis
 */
export const logoutService = async (
  userId: string,
  deps: { users: Pick<UserRepository, "findUserById"> } = { users: userRepo },
) => {
  const user = await deps.users.findUserById(userId);
  if (user) {
    // CLEAR REFRESH TOKEN FROM REDIS
    await redisClient.del(`refresh:${user.id}`);
  }
};
