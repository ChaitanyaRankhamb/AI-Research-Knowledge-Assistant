import type { Request, Response, NextFunction, RequestHandler } from "express";
import { loginService } from "../services/login.service";
import { loginValidation } from "../../../validations/user.login.validation";
import { setAuthCookies } from "../auth-cookie";

export interface LoginControllerDeps {
  login?: typeof loginService;
  validate?: typeof loginValidation;
  setCookies?: typeof setAuthCookies;
}

/**
 * Factory creating the login controller with injectable service and validation dependencies.
 */
export function createLoginController(
  deps: LoginControllerDeps = {},
): RequestHandler {
  const login = deps.login ?? loginService;
  const validate = deps.validate ?? loginValidation;
  const setCookies = deps.setCookies ?? setAuthCookies;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      // extract email from req body
      const { email } = req.body;

      // validate email
      const validation = await validate(email);

      console.log("validated Email", validation);

      // take user and access token from service
      const { user, accessToken, refreshToken } = await login(
        validation.email,
      );

      setCookies(res, { accessToken, refreshToken });

      // send response to frontend
      res.status(200).json({
        success: true,
        message: "Logged in successfully",
        data: {
          user,
        },
      });
    } catch (error) {
      // error handling middleware returns the error
      next(error);
    }
  };
}

/**
 * Controller to handle user login requests and set tokens
 */
export const loginController = createLoginController();
