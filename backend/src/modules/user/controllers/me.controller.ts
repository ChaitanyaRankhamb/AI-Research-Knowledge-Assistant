import type { Request, Response, NextFunction, RequestHandler } from "express";
import { User } from "../../../entities/user/user";

/**
 * Factory creating the current-user profile controller.
 */
export function createGetMeController(): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as Request & { user?: User }).user as User;
      res.status(200).json({
        success: true,
        data: {
          id: user.id.toString(),
          email: user.getEmail(),
          username: user.getUsername(),
          avatar: user.getAvatar(),
        },
      });
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Controller to get current user profile
 */
export const getMeController = createGetMeController();
