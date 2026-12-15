import { Router, type RequestHandler } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware";
import {
  researchExecutionController,
  type ResearchExecutionController,
} from "./research-execution.controller";

export interface ResearchExecutionRouterDeps {
  authMiddleware?: RequestHandler;
  controller?: Pick<ResearchExecutionController, "getStatus" | "retry">;
}

export function createResearchExecutionRouter(
  deps: ResearchExecutionRouterDeps = {},
): Router {
  const router = Router();
  const auth = deps.authMiddleware ?? authMiddleware;
  const controller = deps.controller ?? researchExecutionController;

  router.use(auth);

  router.get("/:executionId", controller.getStatus.bind(controller));
  router.post("/:executionId/retry", controller.retry.bind(controller));

  return router;
}

export default createResearchExecutionRouter();
