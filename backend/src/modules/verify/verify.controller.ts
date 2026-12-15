import type { Request, Response, NextFunction, RequestHandler } from "express";
import { verifyService } from "./verify.service";
import { verifyCodeValidation } from "../../validations/verifyCode.validation";

export interface VerifyControllerDeps {
  verify?: typeof verifyService;
  validate?: typeof verifyCodeValidation;
}

/**
 * Factory creating the email verification controller with injectable dependencies.
 */
export function createVerifyController(
  deps: VerifyControllerDeps = {},
): RequestHandler {
  const verify = deps.verify ?? verifyService;
  const validate = deps.validate ?? verifyCodeValidation;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, code } = req.body;

      // 1. Validate request body
      const validation = validate(email, code);

      // 2. Call the verify service to perform logic
      const result = await verify(validation.email, validation.code);

      // 3. Return a successful response
      res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      // 4. Pass errors to error-handling middleware
      next(error);
    }
  };
}

/**
 * Controller to handle email verification requests.
 * Extracts email and code from request body.
 */
export const verifyController = createVerifyController();
