import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware";
import { researchExecutionController } from "./research-execution.controller";

const router = Router();

router.use(authMiddleware);

router.get(
  "/:executionId",
  researchExecutionController.getStatus.bind(researchExecutionController),
);
router.post(
  "/:executionId/retry",
  researchExecutionController.retry.bind(researchExecutionController),
);

export default router;
