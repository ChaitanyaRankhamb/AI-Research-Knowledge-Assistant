import { randomUUID } from "node:crypto";
import { buildDeterministicQdrantPointId } from "../../../database/mongo/chunk-storage/chunkStorageModelRepo";
import { researchGraphWorkflow } from "../langgraph/research-graph";
import type { ResearchConditionHandler } from "./condition-context";

const handleLargeDocument: ResearchConditionHandler = async ({
  query,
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
  if (!document || document.size < largeContentThresholdBytes) return null;

  console.log(
    `Condition 4: Large document (${(document.size / (1024 * 1024)).toFixed(2)} MB) -> Running LangGraph RAG with ingestionNode (${planApprovalStatus})...`,
  );

  // Derive a deterministic documentId from executionId so retries always reference the same chunks/vectors.
  const initialDocId = executionId
    ? buildDeterministicQdrantPointId(`doc:${executionId}`)
    : randomUUID();
  const graphResult = await researchGraphWorkflow.run({
    query: query || "",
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
    "ingest",
    query || null,
    graphResult,
    planApprovalStatus,
    {
      documentId: graphResult.document?.documentId || initialDocId,
      fileName: document.originalname,
      fileSize: document.size,
      mimeType: document.mimetype,
      totalLoadedDocs: graphResult.ingestionStats?.totalLoadedDocs ?? 0,
      totalChunks: graphResult.ingestionStats?.totalChunks ?? 0,
      retrievedChunksCount: graphResult.retrievedChunks?.length || 0,
    },
  );
};

export default handleLargeDocument;
