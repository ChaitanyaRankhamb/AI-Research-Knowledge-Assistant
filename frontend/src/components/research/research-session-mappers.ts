import type { ResearchPlanStep } from "@/components/api/research-query.api";
import type {
  ResearchSessionDetail,
  ResearchSessionPlan,
} from "@/components/api/research-sessions.api";
import type { ResearchMessage } from "./panel-view/conversation-feed";

// Represents a research session displayed in the sidebar.
export interface ResearchSessionSidebarItem {
  id: string;
  displayName: string;
  namingStatus?: "naming" | "ready" | "failed";
}

// Converts the backend name-generation status into a frontend status.
export function getSidebarNamingStatus(
  status: ResearchSessionDetail["session"]["generatedNameStatus"],
): ResearchSessionSidebarItem["namingStatus"] {
  if (status === "pending" || status === "processing") return "naming";
  if (status === "failed") return "failed";
  return "ready";
}

// Safely extracts executionId from an unknown error object.
export function getExecutionIdFromFailure(
  errors: unknown,
): string | undefined {
  if (
    typeof errors === "object" &&
    errors !== null &&
    "executionId" in errors &&
    typeof errors.executionId === "string"
  ) {
    return errors.executionId;
  }
  return undefined;
}

// Maps the database plan status to the frontend message status.
function mapPlanStatus(
  status: ResearchSessionPlan["status"],
): ResearchMessage["planApprovalStatus"] {
  return status === "pending_approval" ? "awaiting_approval" : "approved";
}

// Converts a stored research plan into the format expected by the UI.
function toResearchPlan(plan: ResearchSessionPlan): ResearchPlanStep[] {
  return plan.plan.steps.map((step) => ({
    id: step.id,
    title: step.title,
    description: step.description,
    dependsOn: [],
    status: "pending",
  }));
}

// Converts session messages and plans into a chronological conversation history.
export function mapSessionHistory(
  detail: ResearchSessionDetail,
): ResearchMessage[] {
  // Allows plans to be found quickly using their IDs.
  const plansById = new Map(detail.plans.map((plan) => [plan.id, plan]));

  // Tracks plans already attached to messages to avoid adding them twice.
  const linkedPlanIds = new Set<string>();

  const history: ResearchMessage[] = [];

  for (const message of detail.messages) {
    // Tool messages are not displayed in the conversation UI.
    if (message.role === "tool") continue;

    // Find the plan associated with this message, if one exists.
    const plan = message.planVersionId
      ? plansById.get(message.planVersionId)
      : undefined;

    if (plan) linkedPlanIds.add(plan.id);

    const webSources = (message.sources || [])
      .filter((src) => Boolean(src.url?.trim()))
      .map((src) => ({
        sourceId: src.sourceId,
        title: src.title,
        url: src.url!.trim(),
        content: src.snippet || "",
        score: src.retrievalScore,
      }));

    const evidenceChunks = (message.sources || [])
      .filter((src) => !src.url?.trim() && Boolean(src.snippet?.trim()))
      .map((src) => src.snippet!.trim());

    // Convert the database message into the frontend message structure.
    history.push({
      id: message.id,
      role: message.role,
      content: message.content,
      executionId: message.executionId,
      researchPlan: plan ? toResearchPlan(plan) : undefined,
      planApprovalStatus: plan ? mapPlanStatus(plan.status) : undefined,
      planIterationCount: plan?.version,
      searchResults: webSources,
      retrievedChunks: evidenceChunks,
      sources: message.sources || [],
      createdAt: message.createdAt,
    });
  }

  // Add plans that exist in the database but are not linked to any message.
  for (const plan of detail.plans) {
    if (linkedPlanIds.has(plan.id)) continue;

    history.push({
      id: `plan-${plan.id}`,
      role: "assistant",
      content: "Research plan",
      researchPlan: toResearchPlan(plan),
      planApprovalStatus: mapPlanStatus(plan.status),
      planIterationCount: plan.version,
      createdAt: plan.createdAt,
    });
  }

  // Sort all messages and standalone plans by creation time.
  return history.sort(
    (left, right) =>
      new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  );
}