
import { Document } from "@langchain/core/documents";
import type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
} from "../../ingestion-graph.types";
import type { DocumentMetadata } from "../../../langchain/document-loader.port";
import {
  toResearchExecutionError,
  type IngestionStepId,
} from "../../../../../entities/research-execution/researchExecution";
import { AppError } from "../../../../../Error/appError";

// Updates the worker heartbeat every 30 seconds to indicate that the step is still running.
export const STEP_HEARTBEAT_INTERVAL_MS = 30_000;

// Checks whether document splitting has already been completed for this ingestion.
export async function hasSplitCompleted(
  ingestionId: string,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
): Promise<{
  completed: boolean;
  existingChunkCount: number;
  extractCompleted: boolean;
}> {
  // Count chunks already saved in MongoDB for this ingestion.
  const existingChunkCount =
    await deps.chunkStorageRepo.countByIngestionId(ingestionId);

  // When execution tracking is disabled, use the chunk count to determine progress.
  if (!config.trackExecutionSteps) {
    return {
      completed: existingChunkCount > 0,
      existingChunkCount,
      extractCompleted: existingChunkCount > 0,
    };
  }

  // Fetch execution steps to check extraction and splitting statuses.
  const steps = await deps.executionRepo.getSteps(
    ingestionId,
    "ingestionNode",
  );
  const extractStep = steps.find((s) => s.stepId === "extractDocument");
  const splitStep = steps.find((s) => s.stepId === "splitIntoChunks");

  // Return the current progress of the ingestion process.
  return {
    completed: splitStep?.status === "completed" || existingChunkCount > 0,
    existingChunkCount,
    extractCompleted: extractStep?.status === "completed",
  };
}

// Executes an ingestion step with worker ownership, heartbeat, and execution tracking.
export async function runTrackedStep<T>(
  ingestionId: string,
  stepId: IngestionStepId,
  workerId: string,
  fn: () => Promise<{
    output: T;
    result: Record<string, unknown>;
    outputSnippet: string;
  }>,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
  options?: { skipCompleteUpdate?: boolean },
): Promise<T> {
  // Execute directly when MongoDB execution tracking is disabled.
  if (!config.trackExecutionSteps) {
    const { output } = await fn();
    return output;
  }

  // Claim the step so that only one worker can execute it at a time.
  const claimed = await deps.executionRepo.claimStep(
    ingestionId,
    stepId,
    workerId,
    "ingestionNode",
  );

  // Handle cases where another worker already owns or completed the step.
  if (!claimed) {
    const steps = await deps.executionRepo.getSteps(
      ingestionId,
      "ingestionNode",
    );
    const current = steps.find((s) => s.stepId === stepId);
    if (current?.status === "completed") {
      throw new Error(`__STEP_ALREADY_COMPLETED__:${stepId}`);
    }
    throw new AppError(
      `Ingestion step "${stepId}" is currently claimed by another worker.`,
      409,
    );
  }

  // Periodically update the heartbeat to show that the worker is still active.
  const heartbeat = setInterval(() => {
    void deps.executionRepo
      .heartbeatStep(ingestionId, stepId, workerId, "ingestionNode")
      .catch((err: unknown) => {
        console.error(
          `[IngestionGraph] Failed to heartbeat step "${stepId}":`,
          err,
        );
      });
  }, STEP_HEARTBEAT_INTERVAL_MS);

  try {
    // Execute the actual operation and collect its output and execution metadata.
    const { output, result, outputSnippet } = await fn();

    // Mark the step as completed and save its execution details in MongoDB.
    if (!options?.skipCompleteUpdate) {
      await deps.executionRepo.completeStep(
        ingestionId,
        stepId,
        workerId,
        {
          result: JSON.stringify(result),
          outputSnippet,
          searchResults: [],
        },
        "ingestionNode",
      );
    }

    return output;
  } catch (error: unknown) {
    // Mark the step as failed and save the error details for debugging or retries.
    await deps.executionRepo.failStep(
      ingestionId,
      stepId,
      workerId,
      toResearchExecutionError(error),
      "ingestionNode",
    );
    throw error;
  } finally {
    // Stop the heartbeat when execution finishes, whether successful or failed.
    clearInterval(heartbeat);
  }
}

// Extracts document content and converts it into LangChain Document objects.
// All extracted content remains in memory until the next node processes it.
export async function performExtractionInMemory(
  state: IngestionGraphStateType,
  deps: IngestionGraphDependencies,
): Promise<Document<DocumentMetadata>[]> {
  const extractedDocs: Document<DocumentMetadata>[] = [];

  // Process the uploaded document when it exceeds the configured size threshold.
  if (state.hasLargeDocument) {
    let rawDoc = state.rawDocument;

    const storageName = deps.fileService.providerName ?? "object storage";

    // If the document buffer is unavailable, retrieve the original file from object storage.
    if (!rawDoc || !rawDoc.buffer || rawDoc.buffer.length === 0) {
      if (!state.storagePath) {
        throw new Error(
          `Missing ${storageName} storagePath for document "${state.fileName}".`,
        );
      }

      const buffer = await deps.fileService.getDocumentBuffer(state.storagePath);

      // Ensure that object storage returned valid document content.
      if (!buffer || buffer.length === 0) {
        throw new Error(
          `Retrieved empty buffer from ${storageName} for "${state.fileName}".`,
        );
      }

      // Reconstruct the document object using the retrieved buffer and metadata.
      rawDoc = {
        originalname: state.fileName,
        mimetype: state.mimeType,
        size: state.sizeBytes,
        buffer,
      };
    }

    // Load the document and extract its text using the document loader.
    const loadedDocs = await deps.documentLoader.loadDocument(rawDoc);
    extractedDocs.push(...loadedDocs);
  }

  // Process large pasted text as a separate LangChain document.
  if (state.hasLargePastedText && state.pastedText) {
    // Calculate the text size in bytes if it was not provided in the initial state.
    const pastedBytes =
      state.pastedTextSizeBytes ??
      Buffer.byteLength(state.pastedText, "utf-8");

    // Assign a suitable name to the pasted-text document.
    const virtualFileName = state.hasLargeDocument
      ? "Pasted Research Text"
      : state.fileName || "Pasted Text";

    // Convert pasted text into a LangChain Document with its source metadata.
    extractedDocs.push(
      new Document<DocumentMetadata>({
        pageContent: state.pastedText,
        metadata: {
          source: "pasted-content",
          fileName: virtualFileName,
          fileSize: pastedBytes,
          mimeType: "text/plain",
        },
      }),
    );
  }

  // Stop ingestion if neither an uploaded document nor pasted text was extracted.
  if (extractedDocs.length === 0) {
    throw new Error("Document extraction returned 0 documents.");
  }

  // Return all extracted documents to the extraction node.
  return extractedDocs;
}
