
import { randomUUID } from "node:crypto";
import type {
  IngestionWorkflowRunnerPort,
  ResearchDocumentFile,
} from "../../../research-query.ports";
import type { ResearchStateType } from "../../../research-state";
import {
  logWorkflowError,
  WorkflowError,
} from "../../../../../utils/api-error-handler";
import { measurePerformance } from "../../../../../utils/performance-monitor";

export interface IngestionNodeDeps {
  ingestionWorkflow: IngestionWorkflowRunnerPort;
  untrackedIngestionWorkflow: IngestionWorkflowRunnerPort;
  largeDocumentThresholdBytes: number;
  createDocumentId: (executionId?: string) => string;
}

/**
 * LangGraph Ingestion Node:
 * Runs the 4-node crash-resilient ingestion workflow before retrieval.
 *
 * Flow: extractDocument -> splitIntoChunks -> processEmbeddings -> storeInQdrant
 */
export async function ingestionNode(
  state: ResearchStateType,
  deps: IngestionNodeDeps,
): Promise<Partial<ResearchStateType>> {
  return measurePerformance("Ingestion", state.executionId, async () => {

  // Skip ingestion when the current research request does not require document ingestion.
  if (state.documentMode !== "ingest") {
    return {
      ingestionStatus: state.ingestionStatus || "not_required",
    };
  }

  // Skip ingestion if the document has already been successfully ingested.
  if (state.ingestionStatus === "completed" && state.document?.documentId) {
    return {
      ingestionStatus: "completed",
    };
  }

  // Get the minimum document size required to trigger ingestion.
  const threshold = deps.largeDocumentThresholdBytes;
  const rawDoc: ResearchDocumentFile | null | undefined = state.rawDocument;

  // Determine document size using available metadata or the uploaded file.
  const rawDocSize = state.document?.sizeBytes ?? rawDoc?.size ?? 0;

  // Check whether the uploaded document meets the ingestion size threshold.
  const hasLargeDocument = Boolean(
    (rawDoc && rawDoc.size >= threshold) ||
      (state.document?.storagePath && rawDocSize >= threshold),
  );

  // Get pasted text and calculate its size in bytes.
  const pastedText = state.pastedText;
  const pastedTextBytes =
    state.pastedTextSizeBytes ??
    (pastedText ? Buffer.byteLength(pastedText, "utf-8") : 0);

  // Check whether pasted text also meets the ingestion threshold.
  const hasLargePastedText = Boolean(
    pastedText && pastedTextBytes >= threshold,
  );

  // Skip ingestion when neither the document nor pasted text is large enough.
  if (!hasLargeDocument && !hasLargePastedText) {
    return {
      ingestionStatus: "not_required",
    };
  }

  // Reuse the execution ID for retries; otherwise generate a new ingestion ID.
  const ingestionId = state.executionId || randomUUID();

  // Reuse the existing document ID or delegate ID generation to injected dependencies.
  const documentId =
    state.document?.documentId || deps.createDocumentId(state.executionId);

  // Resolve document metadata from the existing state or uploaded file.
  const fileName =
    state.document?.fileName || rawDoc?.originalname || "Pasted Text";
  const mimeType =
    state.document?.mimeType || rawDoc?.mimetype || "text/plain";
  const sizeBytes =
    state.document?.sizeBytes ??
    (rawDoc?.size || 0) + (hasLargePastedText ? pastedTextBytes : 0);

  try {
    console.log(
      `[LangGraph Node: ingestionNode] Running 4-node IngestionGraphWorkflow for ingestion "${ingestionId}" (documentId: ${documentId})...`,
    );

    // Select tracked or untracked workflow runner supplied at the composition boundary.
    const workflow = state.executionId
      ? deps.ingestionWorkflow
      : deps.untrackedIngestionWorkflow;

    // Start the ingestion workflow with document details and processing metadata.
    const ingestionResult = await workflow.run({
      ingestionId,
      workerId: state.executionWorkerId,
      documentId,
      documentVersion: 1,
      storagePath: state.document?.storagePath,
      fileName,
      mimeType,
      sizeBytes,
      rawDocument: rawDoc,
      pastedText,
      pastedTextSizeBytes: pastedTextBytes,
      hasLargeDocument,
      hasLargePastedText,
    });

    // Ensure that all ingestion operations completed successfully.
    if (ingestionResult.ingestionStatus !== "completed") {
      throw new Error(
        `Ingestion workflow ended with status "${ingestionResult.ingestionStatus}".`,
      );
    }

    // Update the research state with document metadata and ingestion statistics.
    return {
      document: {
        documentId,
        fileName,
        mimeType,
        sizeBytes,
        ...(state.document?.storagePath
          ? { storagePath: state.document.storagePath }
          : {}),
        ...(state.document?.content
          ? { content: state.document.content }
          : {}),
      },
      ingestionStatus: "completed",
      ingestionStats: {
        totalLoadedDocs: ingestionResult.totalLoadedDocs,
        totalChunks: ingestionResult.totalChunks,
        totalPastedChunks: hasLargePastedText
          ? ingestionResult.totalPastedChunks ?? 0
          : 0,
      },
    };
  } catch (error: unknown) {
    // Log ingestion failure details and convert the error into a workflow error.
    const formatted = logWorkflowError("ingestionNode", error, {
      ingestionId,
      documentId,
      fileName,
      hasLargeDocument,
      hasLargePastedText,
    });
    throw new WorkflowError(formatted);
  }
  });
}
