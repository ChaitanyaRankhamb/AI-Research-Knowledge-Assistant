import type { Request, Response, NextFunction, RequestHandler } from "express";
import { refreshService } from "../services/refresh.service";
import {
  clearAuthCookies,
  REFRESH_TOKEN_COOKIE_NAME,
  setAuthCookies,
} from "../auth-cookie";
import { AppError } from "../../../Error/appError";

export interface RefreshControllerDeps {
  refresh?: typeof refreshService;
  setCookies?: typeof setAuthCookies;
  clearCookies?: typeof clearAuthCookies;
}

/**
 * Factory creating the token refresh controller with injectable dependencies.
 */
export function createRefreshController(
  deps: RefreshControllerDeps = {},
): RequestHandler {
  const refresh = deps.refresh ?? refreshService;
  const setCookies = deps.setCookies ?? setAuthCookies;
  const clearCookies = deps.clearCookies ?? clearAuthCookies;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
      if (!refreshToken) {
        clearCookies(res);
        return res.status(401).json({
          success: false,
          message: "Refresh token missing",
        });
      }

      const tokens = await refresh(refreshToken);
      setCookies(res, tokens);

      return res.status(200).json({
        success: true,
      });
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 401) {
        clearCookies(res);
        return res.status(401).json({
          success: false,
          message: error.message,
        });
      }
      return next(error);
    }
  };
}

/**
 * Controller to handle token refresh requests.
 * The refresh token is stored in an HTTP-only cookie and rotated on use.
 */
export const refreshController = createRefreshController();
