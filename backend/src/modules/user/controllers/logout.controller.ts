import type { Response, NextFunction, RequestHandler } from "express";
import { logoutService } from "../services/logout.service";
import { clearAuthCookies } from "../auth-cookie";
import type { AuthRequest } from "../../../middlewares/auth.middleware";

export interface LogoutControllerDeps {
  logout?: typeof logoutService;
  clearCookies?: typeof clearAuthCookies;
}

/**
 * Factory creating the logout controller with injectable service dependencies.
 */
export function createLogoutController(
  deps: LogoutControllerDeps = {},
): RequestHandler {
  const logout = deps.logout ?? logoutService;
  const clearCookies = deps.clearCookies ?? clearAuthCookies;

  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = req.userId;

      if (userId) {
        await logout(userId);
      }

      clearCookies(res);

      return res.status(200).json({
        success: true,
        message: "Logged out successfully",
      });
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Controller to handle user logout requests
 */
export const logoutController = createLogoutController();
