import type { Request, Response, NextFunction, RequestHandler } from "express";
import { handleGoogleLoginService } from "../services/google.service";
import { User } from "../../../entities/user/user";
import { AppError } from "../../../Error/appError";
import { setAuthCookies } from "../auth-cookie";

export interface googleResponse {
  status: number;
  message: string;
  data: {
    accessToken: string;
    refreshToken: string;
  };
}

export interface GoogleCallbackControllerDeps {
  handleGoogleLogin?: typeof handleGoogleLoginService;
  setCookies?: typeof setAuthCookies;
  frontendUrl?: string;
}

export function createGoogleCallbackController(
  deps: GoogleCallbackControllerDeps = {},
): RequestHandler {
  const handleGoogleLogin = deps.handleGoogleLogin ?? handleGoogleLoginService;
  const setCookies = deps.setCookies ?? setAuthCookies;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user as User;

      if (!user) {
        throw new AppError("User not found from passport", 400);
      }

      const tokens = await handleGoogleLogin(user);
      setCookies(res, tokens);

      const frontendUrl =
        deps.frontendUrl ??
        process.env.FRONTEND_URL ??
        "http://localhost:3000";
      return res.redirect(frontendUrl);
    } catch (error) {
      return next(error);
    }
  };
}

export const googleCallbackController = createGoogleCallbackController();
