import { userRepo } from "../../../database";
import { AppError } from "../../../Error/appError";
import { CreateUserData, type UserRepository } from "../../../entities/user/userRepo";
import { AuthProvider } from "../../../entities/user/AuthProvider";
import { generateVerifyCode } from "../../../utils/generateVerifyCode";
import { generateVerifyExpiry } from "../../../utils/generateVerifyExpiry";
import {
  buildVerificationNotificationPayload,
  notificationProvider,
  type NotificationPort,
} from "../../notifications";

export const registerService = async (
  email: string,
  username: string,
  deps: {
    users?: Pick<UserRepository, "findUserByEmail" | "updateUser" | "createUser">;
    notifications?: NotificationPort;
  } = {},
) => {
  const users = deps.users ?? userRepo;
  const notifications = deps.notifications ?? notificationProvider;

  // check existing user
  const existingUser = await users.findUserByEmail(email);

  console.log("hi, existing user checked successfully");

  if (existingUser) {
    // if exist then check provider and link it
    // check email provider
    const hasEmailProvider = existingUser.hasProvider("credentials");

    // check google provider
    const hasGoogleProvider = existingUser.hasProvider("google");

    // if user already with same email
    if (hasEmailProvider) {
      throw new AppError("User already exist", 400);
    }

    // if user exist with google account, just link this email credentials with account
    if (!hasEmailProvider && hasGoogleProvider) {
      // link user with credentials
      existingUser.addProvider(AuthProvider.credentials(email));

      // update the user
      await users.updateUser(existingUser);
    }
  } else {
    // create new user from scratch with credentials data

    // create random 6 digit number
    const verifyCode = await generateVerifyCode();

    // apply the verification expiry (15 minutes)
    const verifyExpiry = await generateVerifyExpiry();

    // add credentials as auth providers
    const authProvider = AuthProvider.credentials(email);

    // prepare create new user data
    const userData: CreateUserData = {
      email,
      username,
      verificationCode: verifyCode,
      verificationExpiry: verifyExpiry,
      providers: [authProvider],
    };

    const user = await users.createUser(userData);

    if (!user) {
      throw new AppError("Error in user creation. Please try again!", 500);
    }

    if (!user.isEmailVerified()) {
      await notifications.sendVerificationCode(
        buildVerificationNotificationPayload(user, verifyCode),
      );
    }
  }
};
