import type {
  ChatMessage,
  PlanApprovalStatus,
  ResearchPlanStep,
  ResearchStateType,
} from "../research-state";
import type {
  DocumentLoaderPort,
  ResearchDocumentFile,
  ResearchWorkflowRunnerPort,
} from "../research-query.ports";

export interface ResearchConditionContext {
  query: string | undefined;
  pastedText: string | undefined;
  pastedTextSizeBytes: number;
  document: ResearchDocumentFile | undefined;
  documentStoragePath?: string;
  conversationHistory: ChatMessage[];
  planApprovalStatus: PlanApprovalStatus;
  userPlanEdits: string | undefined;
  researchPlan: ResearchPlanStep[];
  executionId?: string;
  largeContentThresholdBytes: number;
  runResearchGraph: ResearchWorkflowRunnerPort["run"];
  extractDocumentText: DocumentLoaderPort["extractRawText"];
  createDocumentId: (executionId?: string) => string;
  formatResponse: (
    mode: string,
    query: string | null,
    graphResult: ResearchStateType,
    planApprovalStatus: PlanApprovalStatus,
    extra?: Record<string, unknown>,
  ) => unknown;
}

export type ResearchConditionHandler = (
  context: ResearchConditionContext,
) => Promise<unknown | null>;
