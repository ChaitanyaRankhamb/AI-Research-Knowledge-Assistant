import { Router, type RequestHandler } from "express";
import {
  createGoogleOAuthCallbackMiddleware,
  createGoogleOAuthStartMiddleware,
} from "../../config/passport.config";
import { authMiddleware } from "../../middlewares/auth.middleware";
import { googleCallbackController } from "./controllers/google.controller";
import { loginController } from "./controllers/login.controller";
import { logoutController } from "./controllers/logout.controller";
import { getMeController } from "./controllers/me.controller";
import { refreshController } from "./controllers/refresh.controller";
import { registerController } from "./controllers/register.controller";

export interface UserRouterDeps {
  authMiddleware?: RequestHandler;
  googleAuth?: RequestHandler;
  googleCallbackAuth?: RequestHandler;
  register?: RequestHandler;
  login?: RequestHandler;
  refresh?: RequestHandler;
  logout?: RequestHandler;
  googleCallback?: RequestHandler;
  getMe?: RequestHandler;
}

function createLazyMiddleware(factory: () => RequestHandler): RequestHandler {
  let cached: RequestHandler | undefined;
  return (req, res, next) => {
    if (!cached) {
      cached = factory();
    }
    return cached(req, res, next);
  };
}

export function createUserRouter(deps: UserRouterDeps = {}): Router {
  const router = Router();
  const auth = deps.authMiddleware ?? authMiddleware;
  const googleAuth =
    deps.googleAuth ?? createLazyMiddleware(createGoogleOAuthStartMiddleware);
  const googleCallbackAuth =
    deps.googleCallbackAuth ??
    createLazyMiddleware(createGoogleOAuthCallbackMiddleware);

  // credentials routes
  router.post("/register", deps.register ?? registerController);
  router.post("/login", deps.login ?? loginController);
  router.post("/refresh", deps.refresh ?? refreshController);

  // OAuth google routes
  // Starts the Google OAuth flow
  router.get("/google", googleAuth);

  // Handles the Google OAuth callback
  router.get(
    "/google/callback",
    googleCallbackAuth,
    deps.googleCallback ?? googleCallbackController,
  );

  // protected routes
  // Returns current user profile
  router.get("/me", auth, deps.getMe ?? getMeController);

  // Handles user logout
  router.post("/logout", auth, deps.logout ?? logoutController);

  return router;
}

export default createUserRouter();
