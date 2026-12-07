import { Document } from "@langchain/core/documents";
import { randomUUID } from "node:crypto";
import { ingestionPipeline } from "../../langchain/document-ingestion-pipeline";
import {
  DocumentLoader,
  type ResearchDocumentFile,
} from "../../langchain/document-loader";
import { embeddingService } from "../../langchain/embedding.service";
import { textSplitterService } from "../../langchain/text-splitter";
import { vectorStoreService } from "../../langchain/vector-store/vector-store.service";
import { fileService } from "../../minio/file.service";
import type { ResearchStateType } from "../../research-state";
import {
  logWorkflowError,
  WorkflowError,
} from "../../../../utils/api-error-handler";

/**
 * LangGraph Ingestion Node:
 * Executes document loading, chunking, embedding, and Qdrant vector storage
 * inside the tracked LangGraph execution flow prior to retrievalNode.
 */
export async function ingestionNode(
  state: ResearchStateType,
): Promise<Partial<ResearchStateType>> {
  if (state.documentMode !== "ingest") {
    return {
      ingestionStatus: state.ingestionStatus || "not_required",
    };
  }

  if (state.ingestionStatus === "completed" && state.document?.documentId) {
    return {
      ingestionStatus: "completed",
    };
  }

  const threshold = DocumentLoader.LARGE_DOCUMENT_THRESHOLD_BYTES;
  let rawDoc: ResearchDocumentFile | null | undefined = state.rawDocument;

  if (
    !rawDoc &&
    state.document?.storagePath &&
    state.document.sizeBytes >= threshold
  ) {
    const buffer = await fileService.getDocumentBuffer(
      state.document.storagePath,
    );
    rawDoc = {
      originalname: state.document.fileName,
      mimetype: state.document.mimeType,
      size: state.document.sizeBytes,
      buffer,
    };
  }

  const hasLargeDocument = Boolean(rawDoc && rawDoc.size >= threshold);
  const pastedText = state.pastedText;
  const pastedTextBytes =
    state.pastedTextSizeBytes ??
    (pastedText ? Buffer.byteLength(pastedText, "utf-8") : 0);
  const hasLargePastedText = Boolean(
    pastedText && pastedTextBytes >= threshold,
  );

  if (!hasLargeDocument && !hasLargePastedText) {
    return {
      ingestionStatus: "not_required",
    };
  }

  let documentId = state.document?.documentId || randomUUID();
  let totalLoadedDocs = 0;
  let totalChunks = 0;
  let totalPastedChunks = 0;

  try {
    console.log(
      `[LangGraph Node: ingestionNode] Starting ingestion (largeDoc=${hasLargeDocument}, largePastedText=${hasLargePastedText})...`,
    );

    if (hasLargeDocument && rawDoc) {
      const ingestionResult = await ingestionPipeline.run(rawDoc, documentId);
      if (ingestionResult.status === "failed") {
        throw new Error(
          `Ingestion pipeline failed for ${rawDoc.originalname}: ${ingestionResult.error || "Unknown error"}`,
        );
      }

      documentId = ingestionResult.documentId;
      totalLoadedDocs = ingestionResult.totalLoadedDocs;
      totalChunks = ingestionResult.totalChunks;
    }

    if (hasLargePastedText && pastedText) {
      const virtualFileName =
        state.document?.fileName && !hasLargeDocument
          ? state.document.fileName
          : "Pasted Research Text";

      const virtualDoc = new Document({
        pageContent: pastedText,
        metadata: {
          source: "pasted-content",
          fileName: virtualFileName,
          fileSize: pastedTextBytes,
          mimeType: "text/plain",
        },
      });

      const pastedChunks = await textSplitterService.splitDocuments([
        virtualDoc,
      ]);

      const embeddedPastedChunks =
        await embeddingService.embedDocuments(pastedChunks);
        
      const storeResult = await vectorStoreService.storeChunks(
        documentId,
        embeddedPastedChunks,
      );

      if (!storeResult.success) {
        throw new Error(
          `Failed to store pasted text vectors for documentId "${documentId}".`,
        );
      }

      totalPastedChunks = pastedChunks.length;
      if (!hasLargeDocument) {
        totalLoadedDocs = 1;
        totalChunks = pastedChunks.length;
      }
    }

    console.log(
      `[LangGraph Node: ingestionNode] Completed ingestion for documentId "${documentId}" (chunks: ${totalChunks}, pastedChunks: ${totalPastedChunks}).`,
    );

    return {
      document: {
        documentId,
        fileName:
          state.document?.fileName || rawDoc?.originalname || "Pasted Text",
        mimeType:
          state.document?.mimeType || rawDoc?.mimetype || "text/plain",
        sizeBytes:
          state.document?.sizeBytes ??
          (rawDoc?.size || 0) + (hasLargePastedText ? pastedTextBytes : 0),
        ...(state.document?.storagePath
          ? { storagePath: state.document.storagePath }
          : {}),
        ...(state.document?.content
          ? { content: state.document.content }
          : {}),
      },
      ingestionStatus: "completed",
      ingestionStats: {
        totalLoadedDocs,
        totalChunks,
        totalPastedChunks,
      },
    };
  } catch (error: unknown) {
    const formatted = logWorkflowError("ingestionNode", error, {
      documentId,
      fileName: state.document?.fileName || rawDoc?.originalname,
      hasLargeDocument,
      hasLargePastedText,
    });
    throw new WorkflowError(formatted);
  }
}
