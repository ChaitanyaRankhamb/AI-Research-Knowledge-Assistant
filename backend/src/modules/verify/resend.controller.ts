import type { Request, Response, NextFunction, RequestHandler } from "express";
import { resendService } from "./resend.service";
import { resendValidation } from "../../validations/resend.validation";

export interface ResendControllerDeps {
  resend?: typeof resendService;
  validate?: typeof resendValidation;
}

/**
 * Factory creating the resend-verification-code controller with injectable dependencies.
 */
export function createResendController(
  deps: ResendControllerDeps = {},
): RequestHandler {
  const resend = deps.resend ?? resendService;
  const validate = deps.validate ?? resendValidation;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Extract email from body
      const email = req.body.email;

      // 1. Validate request email
      const validation = await validate(email);

      // 2. Call the resend service
      const result = await resend(validation.email);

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
 * Controller to handle requests for resending verification codes.
 * Extracts email from request body or query parameters.
 */
export const resendController = createResendController();
