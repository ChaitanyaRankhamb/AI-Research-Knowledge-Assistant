import { randomUUID } from "node:crypto";
import { buildDeterministicQdrantPointId } from "../../../database/mongo/chunk-storage/chunkStorageModelRepo";
import { researchGraphWorkflow } from "../langgraph/research-graph";
import type { ResearchConditionHandler } from "./condition-context";

const handleLargeDocumentSmallPastedText: ResearchConditionHandler =
  async ({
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
      pastedTextSizeBytes >= largeContentThresholdBytes
    ) {
      return null;
    }

    const initialDocId = executionId
      ? buildDeterministicQdrantPointId(`doc:${executionId}`)
      : randomUUID();
    const augmentedQuery = query
      ? `${query}\n\nContext Notes:\n${pastedText}`
      : pastedText;

    const graphResult = await researchGraphWorkflow.run({
      query: augmentedQuery,
      documentMode: "ingest",
      document: {
        documentId: initialDocId,
        fileName: document.originalname,
        mimeType: document.mimetype,
        sizeBytes: document.size,
        ...(documentStoragePath ? { storagePath: documentStoragePath } : {}),
      },
      rawDocument: document,
      ingestionStatus: "pending",
      conversationHistory,
      planApprovalStatus,
      userPlanEdits,
      researchPlan,
      executionId,
    });

    return formatResponse(
      "large_doc_ingest_small_pasted_direct",
      query || null,
      graphResult,
      planApprovalStatus,
      {
        documentId: graphResult.document?.documentId || initialDocId,
        documentFile: document.originalname,
        pastedTextBytes: pastedTextSizeBytes,
        totalChunks: graphResult.ingestionStats?.totalChunks ?? 0,
        retrievedChunksCount: graphResult.retrievedChunks?.length || 0,
      },
    );
  };

export default handleLargeDocumentSmallPastedText;
