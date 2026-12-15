import type { ResearchConditionHandler } from "./condition-context";

const handleSmallDocumentLargePastedText: ResearchConditionHandler =
  async ({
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
      pastedTextSizeBytes < largeContentThresholdBytes
    ) {
      return null;
    }

    const extractedDocText = await extractDocumentText(document);
    const pastedDocId = createDocumentId(executionId);

    const graphResult = await runResearchGraph({
      query: query || "",
      documentMode: "ingest",
      document: {
        documentId: pastedDocId,
        fileName: "Pasted Research Text",
        mimeType: "text/plain",
        sizeBytes: pastedTextSizeBytes,
        content: `=== DOCUMENT CONTEXT (${document.originalname}) ===\n${extractedDocText}`,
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
      "small_doc_direct_large_pasted_ingest",
      query || null,
      graphResult,
      planApprovalStatus,
      {
        pastedTextId: graphResult.document?.documentId || pastedDocId,
        documentFile: document.originalname,
        totalChunks: graphResult.ingestionStats?.totalChunks ?? 0,
        retrievedChunksCount: graphResult.retrievedChunks?.length || 0,
      },
    );
  };

export default handleSmallDocumentLargePastedText;
