import { Router, type RequestHandler } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware";
import documentUpload from "../../middlewares/document-upload.middleware";
import {
  researchQueryController,
  type ResearchQueryController,
} from "./research-query.controller";

export interface ResearchQueryRouterDeps {
  authMiddleware?: RequestHandler;
  documentUpload?: RequestHandler;
  controller?: Pick<ResearchQueryController, "handleResearchQuery">;
}

export function createResearchQueryRouter(
  deps: ResearchQueryRouterDeps = {},
): Router {
  const router = Router();
  const auth = deps.authMiddleware ?? authMiddleware;
  const upload = deps.documentUpload ?? documentUpload;
  const controller = deps.controller ?? researchQueryController;

  router.post(
    "/research-query",
    auth,
    upload,
    controller.handleResearchQuery.bind(controller),
  );

  return router;
}

export default createResearchQueryRouter();
