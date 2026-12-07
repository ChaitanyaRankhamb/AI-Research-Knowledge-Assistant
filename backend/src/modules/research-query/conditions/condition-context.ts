import type {
  ChatMessage,
  PlanApprovalStatus,
  ResearchPlanStep,
  ResearchStateType,
} from "../research-state";
import type { ResearchDocumentFile } from "../langchain/document-loader";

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
