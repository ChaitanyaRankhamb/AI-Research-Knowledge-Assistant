import { randomUUID } from "node:crypto";
import { buildDeterministicQdrantPointId } from "../../../database/mongo/chunk-storage/chunkStorageModelRepo";
import { documentLoader } from "../langchain/document-loader";
import { researchGraphWorkflow } from "../langgraph/research-graph";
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

    const extractedDocText = await documentLoader.extractRawText(document);
    const pastedDocId = executionId
      ? buildDeterministicQdrantPointId(`doc:${executionId}`)
      : randomUUID();

    const graphResult = await researchGraphWorkflow.run({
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
