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
  createDocumentId,
  runResearchGraph,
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

  const initialDocId = createDocumentId(executionId);
  const graphResult = await runResearchGraph({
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
