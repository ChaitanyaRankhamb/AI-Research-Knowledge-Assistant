import type { RequestHandler } from "express";
import passport, { type PassportStatic } from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { userRepo } from "../database";
import { AuthProvider } from "../entities/user/AuthProvider";
import type { UserRepository } from "../entities/user/userRepo";
import { AppError } from "../Error/appError";

export interface GoogleOAuthProfile {
  id: string;
  displayName?: string;
  emails?: Array<{ value: string }>;
  photos?: Array<{ value: string }>;
}

export interface PassportGoogleConfigDeps {
  passportInstance?: Pick<PassportStatic, "use" | "initialize" | "authenticate">;
  users?: UserRepository;
  clientID?: string;
  clientSecret?: string;
  callbackURL?: string;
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

let isGoogleStrategyConfigured = false;

/**
 * Lazily registers the Google OAuth strategy so importing this module
 * does not execute dotenv or register Passport strategies prematurely.
 */
export function configureGooglePassportStrategy(
  deps: PassportGoogleConfigDeps = {},
): PassportStatic {
  const targetPassport = (deps.passportInstance ?? passport) as PassportStatic;
  const users = deps.users ?? userRepo;
  const shouldCacheDefault =
    deps.passportInstance === undefined &&
    deps.users === undefined &&
    deps.clientID === undefined &&
    deps.clientSecret === undefined &&
    deps.callbackURL === undefined;

  if (shouldCacheDefault && isGoogleStrategyConfigured) {
    return targetPassport;
  }

  targetPassport.use(
    new GoogleStrategy(
      {
        clientID: deps.clientID ?? process.env.GOOGLE_CLIENT_ID ?? "",
        clientSecret:
          deps.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "",
        callbackURL: deps.callbackURL ?? process.env.GOOGLE_CALLBACK_URL ?? "",
      },
      async (_accessToken, _refreshToken, profile, cb) => {
        try {
          const user = await handleGoogleOAuthProfile(profile, users);
          return cb(null, user);
        } catch (error) {
          return cb(error as Error);
        }
      },
    ),
  );

  if (shouldCacheDefault) {
    isGoogleStrategyConfigured = true;
  }

  return targetPassport;
}

export function initializePassport(
  deps: PassportGoogleConfigDeps = {},
): RequestHandler {
  const configuredPassport = configureGooglePassportStrategy(deps);
  return configuredPassport.initialize();
}

export function createGoogleOAuthStartMiddleware(
  deps: PassportGoogleConfigDeps = {},
): RequestHandler {
  const configuredPassport = configureGooglePassportStrategy(deps);
  return configuredPassport.authenticate("google", {
    scope: ["profile", "email"],
  }) as RequestHandler;
}

export function createGoogleOAuthCallbackMiddleware(
  deps: PassportGoogleConfigDeps = {},
): RequestHandler {
  const configuredPassport = configureGooglePassportStrategy(deps);
  return configuredPassport.authenticate("google", {
    session: false,
  }) as RequestHandler;
}

export default passport;
