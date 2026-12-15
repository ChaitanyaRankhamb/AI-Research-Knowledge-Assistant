import type { Request, Response, NextFunction, RequestHandler } from "express";
import { checkUsernameService } from "./checkUsername.service";

export interface CheckUsernameControllerDeps {
  checkUsername?: typeof checkUsernameService;
}

/**
 * Factory creating the username availability controller with injectable dependencies.
 */
export function createCheckUsernameController(
  deps: CheckUsernameControllerDeps = {},
): RequestHandler {
  const checkUsername = deps.checkUsername ?? checkUsernameService;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { username } = req.query;

      if (!username || typeof username !== "string") {
        res.status(400).json({
          success: false,
          message: "Username is required as a query parameter.",
        });
        return;
      }

      const isAvailable = await checkUsername(username);

      res.status(200).json({
        success: true,
        available: isAvailable,
        message: isAvailable
          ? "Username is available"
          : "Username is already taken",
      });
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Controller to handle username availability checks.
 */
export const checkUsernameController = createCheckUsernameController();
