import { ChatMessageSchema, ResearchPlanStepSchema } from "../modules/research-query/research-state";
import { z } from "zod";

const parseJsonField = (value: unknown) => {
  if (typeof value !== "string") return value;

  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

export const UserRequestSchema = z.object({
  conversationHistory: z.preprocess(
    parseJsonField,
    z.array(ChatMessageSchema).optional(),
  ),
  researchPlan: z.preprocess(
    parseJsonField,
    z.array(ResearchPlanStepSchema).optional(),
  ),
  query: z.string().optional(),
  sessionId: z.string().trim().min(1).optional(),
  executionId: z.string().trim().min(1).optional(),
  requestId: z.string().trim().min(1).optional(),
  pastedText: z.string().optional(),
  userPlanEdits: z.string().optional(),
  action: z.enum(["generate_plan", "edit_plan", "approve_plan"]).optional(),
  planApproved: z.boolean().optional(),
});
