import { Router, type RequestHandler } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware";
import {
  researchSessionController,
  type ResearchSessionController,
} from "./research-session.controller";

export interface ResearchSessionRouterDeps {
  authMiddleware?: RequestHandler;
  controller?: Pick<
    ResearchSessionController,
    "list" | "get" | "rename" | "delete"
  >;
}

export function createResearchSessionRouter(
  deps: ResearchSessionRouterDeps = {},
): Router {
  const router = Router();
  const auth = deps.authMiddleware ?? authMiddleware;
  const controller = deps.controller ?? researchSessionController;

  router.use(auth);

  router.get("/", controller.list.bind(controller));
  router.get("/:sessionId", controller.get.bind(controller));
  router.patch("/:sessionId", controller.rename.bind(controller));
  router.delete("/:sessionId", controller.delete.bind(controller));

  return router;
}

export default createResearchSessionRouter();
