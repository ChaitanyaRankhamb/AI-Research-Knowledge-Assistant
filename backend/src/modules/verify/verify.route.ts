import { Router, type RequestHandler } from "express";
import { verifyController } from "./verify.controller";
import { resendController } from "./resend.controller";

export interface VerifyRouterDeps {
  verify?: RequestHandler;
  resend?: RequestHandler;
}

export function createVerifyRouter(deps: VerifyRouterDeps = {}): Router {
  const router = Router();

  // Route to verify user email with a code
  // Expected body: { email: string, code: number }
  router.post("/", deps.verify ?? verifyController);

  // Route to resend the verification code
  // Expected body or query: { email: string }
  router.post("/resend-verification-code", deps.resend ?? resendController);

  return router;
}

export default createVerifyRouter();
