import dotenv from 'dotenv';
import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { userRepo } from "../database";
import { AuthProvider } from "../entities/user/AuthProvider";
import type { UserRepository } from "../entities/user/userRepo";
import { AppError } from "../Error/appError";

dotenv.config({
  path:
    process.env.NODE_ENV === "production" ? ".env.production" : ".env",
});

export interface GoogleOAuthProfile {
  id: string;
  displayName?: string;
  emails?: Array<{ value: string }>;
  photos?: Array<{ value: string }>;
}

// Resolves, links, or provisions a Google OAuth user through the UserRepository port.
export async function handleGoogleOAuthProfile(
  profile: GoogleOAuthProfile,
  users: UserRepository = userRepo,
) {
  const email = profile.emails?.[0]?.value;
  if (!email) {
    throw new AppError("No email found in google profile", 500);
  }

  let user = await users.findByProvider("google", profile.id);
  if (user) {
    return user;
  }

  user = await users.findUserByEmail(email);
  if (user) {
    if (!user.hasProvider("google")) {
      user.addProvider(AuthProvider.google(profile.id));
      await users.updateUser(user);
    }
    return user;
  }

  return users.createUser({
    email,
    username: profile.displayName,
    avatar: profile.photos?.[0]?.value,
    emailVerified: true,
    providers: [AuthProvider.google(profile.id)],
  });
}

// registered google strategy in passport
passport.use(
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      callbackURL: process.env.GOOGLE_CALLBACK_URL || "",
    },
    async (_accessToken, _refreshToken, profile, cb) => {
      try {
        const user = await handleGoogleOAuthProfile(profile);
        return cb(null, user);
      } catch (error) {
        return cb(error as Error);
      }
    },
  ),
);

export default passport;
