import type { ResearchConditionHandler } from "./condition-context";

const handleBothSmall: ResearchConditionHandler = async ({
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
  extractDocumentText,
  createDocumentId,
  runResearchGraph,
  formatResponse,
}) => {
  if (
    !document ||
    !pastedText ||
    document.size >= largeContentThresholdBytes ||
    pastedTextSizeBytes >= largeContentThresholdBytes
  ) {
    return null;
  }

  const extractedDocText = await extractDocumentText(document);
  const combinedContent = `=== DOCUMENT CONTENT (${document.originalname}) ===\n${extractedDocText}\n\n=== PASTED USER RESEARCH CONTEXT ===\n${pastedText}`;
  const docId = createDocumentId();
  const graphResult = await runResearchGraph({
    query: query || "",
    documentMode: "direct",
    document: {
      documentId: docId,
      fileName: `${document.originalname} + Pasted Text`,
      mimeType: "text/plain",
      sizeBytes: document.size + pastedTextSizeBytes,
      content: combinedContent,
    },
    conversationHistory,
    planApprovalStatus,
    userPlanEdits,
    researchPlan,
    executionId,
  });

  return formatResponse(
    "dual_direct_small",
    query || null,
    graphResult,
    planApprovalStatus,
    {
      documentId: docId,
      documentFile: document.originalname,
      pastedTextBytes: pastedTextSizeBytes,
    },
  );
};

export default handleBothSmall;
