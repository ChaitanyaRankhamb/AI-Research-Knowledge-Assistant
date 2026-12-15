
import type {
  PlanApprovalStatus,
  ResearchStateType,
} from "./research-state";

export class ResearchQueryFormatService {
  public formatResponse(
    mode: string,
    query: string | null,
    graphResult: ResearchStateType,
    planApprovalStatus: PlanApprovalStatus,
    extra: Record<string, unknown> = {},
  ) {
    // Prepare the common response fields using graph state with fallback values.
    const base = {
      mode,
      query,
      planApprovalStatus:
        graphResult.planApprovalStatus || planApprovalStatus,
      researchPlan: graphResult.researchPlan || [],
      planIterationCount: graphResult.planIterationCount || 1,
      conversationHistory: graphResult.conversationHistory || [],
      retrievedChunks: graphResult.retrievedChunks || [],
      searchResults: graphResult.searchResults || [],
      ...extra,
    };

    // Include the final answer only after the research plan is approved.
    if (planApprovalStatus === "approved") {
      return {
        ...base,
        answer: graphResult.finalAnswer,
      };
    }

    // Return the common response without an answer if not approved.
    return base;
  }
}

export const researchQueryFormatService =
  new ResearchQueryFormatService();
