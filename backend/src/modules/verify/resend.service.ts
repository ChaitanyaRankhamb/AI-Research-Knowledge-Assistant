import { userRepo } from "../../database";
import type { UserRepository } from "../../entities/user/userRepo";
import { AppError } from "../../Error/appError";
import { generateVerifyExpiry } from "../../utils/generateVerifyExpiry";
import { generateVerifyCode } from "../../utils/generateVerifyCode";
import {
  buildVerificationNotificationPayload,
  notificationProvider,
  type NotificationPort,
} from "../notifications";

export const resendService = async (
  email: string,
  deps: {
    users?: Pick<UserRepository, "findUserByEmail" | "updateUser">;
    notifications?: NotificationPort;
  } = {},
) => {
  const users = deps.users ?? userRepo;
  const notifications = deps.notifications ?? notificationProvider;

  // 1. Find user by email
  const user = await users.findUserByEmail(email);

  if (!user) {
    throw new AppError("User not found", 404);
  }

  // 2. Check if user is already verified
  if (user.isEmailVerified()) {
    throw new AppError("Email is already verified", 400);
  }

  // 3. Generate a new verification code and expiry
  // generate random 6 digit number
  const verifyCode = await generateVerifyCode();

  // apply the verification expiry (15 minutes)
  const verifyExpiry = await generateVerifyExpiry();

  // 4. Update the user entity with new verification data
  user.setVerification(verifyCode, verifyExpiry);

  // 5. Update the user record in the database
  await users.updateUser(user);

  // 6. Send the verification code through the injected NotificationPort
  await notifications.sendVerificationCode(
    buildVerificationNotificationPayload(user, verifyCode),
  );

  return {
    message: "A new verification code has been sent to your email",
  };
};
