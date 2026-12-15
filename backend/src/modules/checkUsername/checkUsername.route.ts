import { Router, type RequestHandler } from "express";
import { checkUsernameController } from "./checkUsername.controller";

export interface CheckUsernameRouterDeps {
  checkUsername?: RequestHandler;
}

export function createCheckUsernameRouter(
  deps: CheckUsernameRouterDeps = {},
): Router {
  const router = Router();

  /**
   * Route to check username availability.
   * Expected query param: ?username=example
   */
  router.get("/", deps.checkUsername ?? checkUsernameController);

  return router;
}

export default createCheckUsernameRouter();
