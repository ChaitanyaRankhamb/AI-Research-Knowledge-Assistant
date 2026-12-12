import { randomUUID } from "node:crypto";
import { buildDeterministicPointId } from "../langchain/vector-store";
import { researchGraphWorkflow } from "../langgraph/research-graph";
import type { ResearchConditionHandler } from "./condition-context";

const handleLargePastedText: ResearchConditionHandler = async ({
  query,
  pastedText,
  pastedTextSizeBytes,
  document,
  conversationHistory,
  planApprovalStatus,
  userPlanEdits,
  researchPlan,
  executionId,
  largeContentThresholdBytes,
  formatResponse,
}) => {
  if (
    !pastedText ||
    document ||
    pastedTextSizeBytes < largeContentThresholdBytes
  ) {
    return null;
  }

  console.log(
    `Condition 5: Large pasted text (${(pastedTextSizeBytes / (1024 * 1024)).toFixed(2)} MB) -> Running LangGraph RAG with ingestionNode (${planApprovalStatus})...`,
  );

  const docId = executionId
    ? buildDeterministicPointId(`doc:${executionId}`)
    : randomUUID();
  const graphResult = await researchGraphWorkflow.run({
    query: query || "",
    documentMode: "ingest",
    document: {
      documentId: docId,
      fileName: "Pasted Text",
      mimeType: "text/plain",
      sizeBytes: pastedTextSizeBytes,
    },
    pastedText,
    pastedTextSizeBytes,
    ingestionStatus: "pending",
    conversationHistory,
    planApprovalStatus,
    userPlanEdits,
    researchPlan,
    executionId,
  });

  return formatResponse(
    "ingest_pasted_text",
    query || null,
    graphResult,
    planApprovalStatus,
    {
      documentId: graphResult.document?.documentId || docId,
      textSizeBytes: pastedTextSizeBytes,
      totalChunks: graphResult.ingestionStats?.totalChunks ?? 0,
      retrievedChunksCount: graphResult.retrievedChunks?.length || 0,
    },
  );
};

export default handleLargePastedText;
