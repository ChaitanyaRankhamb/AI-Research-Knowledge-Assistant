import type { Request, Response, NextFunction, RequestHandler } from "express";
import { registerService } from "../services/register.service";
import { registerValidation } from "../../../validations/user.register.validation";

export interface RegisterControllerDeps {
  register?: typeof registerService;
  validate?: typeof registerValidation;
}

/**
 * Factory creating the registration controller with injectable service and validation dependencies.
 */
export function createRegisterController(
  deps: RegisterControllerDeps = {},
): RequestHandler {
  const register = deps.register ?? registerService;
  const validate = deps.validate ?? registerValidation;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, username } = req.body;

      // validate the incoming fields
      const validatedData = await validate(username, email);

      // call the register service with validated data
      const user = await register(validatedData.email, validatedData.username);

      res.status(201).json({
        success: true,
        message: "User registered successfully",
        data: user,
      });
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Controller to handle user registration requests
 */
export const registerController = createRegisterController();
