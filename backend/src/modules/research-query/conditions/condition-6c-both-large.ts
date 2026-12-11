import { randomUUID } from "node:crypto";
import { buildDeterministicQdrantPointId } from "../../../database/mongo/chunk-storage/chunkStorageModelRepo";
import { researchGraphWorkflow } from "../langgraph/research-graph";
import type { ResearchConditionHandler } from "./condition-context";

const handleBothLarge: ResearchConditionHandler = async ({
  query,
  pastedText,
  pastedTextSizeBytes,
  document,
  documentStoragePath,
  conversationHistory,
  planApprovalStatus,
  userPlanEdits,
  researchPlan,
  executionId,
  largeContentThresholdBytes,
  formatResponse,
}) => {
  if (
    !document ||
    !pastedText ||
    document.size < largeContentThresholdBytes ||
    pastedTextSizeBytes < largeContentThresholdBytes
  ) {
    return null;
  }

  const initialDocId = executionId
    ? buildDeterministicQdrantPointId(`doc:${executionId}`)
    : randomUUID();
  const graphResult = await researchGraphWorkflow.run({
    query: query || "",
    documentMode: "ingest",
    document: {
      documentId: initialDocId,
      fileName: `${document.originalname} + Pasted Text`,
      mimeType: "multipart/mixed",
      sizeBytes: document.size + pastedTextSizeBytes,
      ...(documentStoragePath ? { storagePath: documentStoragePath } : {}),
    },
    rawDocument: document,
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
    "dual_large_ingest",
    query || null,
    graphResult,
    planApprovalStatus,
    {
      documentId: graphResult.document?.documentId || initialDocId,
      documentFile: document.originalname,
      totalDocumentChunks: graphResult.ingestionStats?.totalChunks ?? 0,
      totalPastedChunks: graphResult.ingestionStats?.totalPastedChunks ?? 0,
      retrievedChunksCount: graphResult.retrievedChunks?.length || 0,
    },
  );
};

export default handleBothLarge;
