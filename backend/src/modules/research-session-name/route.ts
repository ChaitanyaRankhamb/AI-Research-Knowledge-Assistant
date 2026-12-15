import { Router, type RequestHandler } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware";
import {
  researchSessionNameController,
  type ResearchSessionNameController,
} from "./research-session-name.controller";

export interface ResearchSessionNameRouterDeps {
  authMiddleware?: RequestHandler;
  controller?: Pick<ResearchSessionNameController, "handleGenerateName">;
}

export function createResearchSessionNameRouter(
  deps: ResearchSessionNameRouterDeps = {},
): Router {
  const router = Router();
  const auth = deps.authMiddleware ?? authMiddleware;
  const controller = deps.controller ?? researchSessionNameController;

  router.post(
    "/research-session-name",
    auth,
    controller.handleGenerateName.bind(controller),
  );

  return router;
}

export default createResearchSessionNameRouter();
