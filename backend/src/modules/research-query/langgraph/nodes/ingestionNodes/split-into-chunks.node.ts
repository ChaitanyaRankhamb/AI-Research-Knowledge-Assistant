
import { Document } from "@langchain/core/documents";
import { buildDeterministicChunkId } from "../../../../../entities/chunk-storage/chunkStorage";
import type { CreateChunkStorageInput } from "../../../../../entities/chunk-storage/chunkStorageRepo";
import type { ChunkMetadata } from "../../../langchain/text-splitter.port";
import type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
} from "../../ingestion-graph.types";
import { hasSplitCompleted, runTrackedStep } from "./ingestion-node.helpers.js";

// Splits extracted documents into chunks and persists them in MongoDB.
export async function splitIntoChunksNode(
  state: IngestionGraphStateType,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
): Promise<Partial<IngestionGraphStateType>> {

  // Check whether chunks were already created in a previous attempt.
  const splitCheck = await hasSplitCompleted(state.ingestionId, deps, config);

  // Skip splitting if chunks already exist to prevent duplicate records.
  if (splitCheck.completed && splitCheck.existingChunkCount > 0) {

    // Update execution tracking if chunks were persisted but the step was not marked completed.
    if (config.trackExecutionSteps) {
      const steps = await deps.executionRepo.getSteps(
        state.ingestionId,
        "ingestionNode",
      );
      const splitStep = steps.find((s) => s.stepId === "splitIntoChunks");

      if (splitStep && splitStep.status !== "completed") {
        // Claim the step before updating its execution status.
        const claimed = await deps.executionRepo.claimStep(
          state.ingestionId,
          "splitIntoChunks",
          state.workerId,
          "ingestionNode",
        );

        if (claimed) {
          // Mark the step completed using the chunks already stored in MongoDB.
          await deps.executionRepo.completeStep(
            state.ingestionId,
            "splitIntoChunks",
            state.workerId,
            {
              result: JSON.stringify({
                totalChunks: splitCheck.existingChunkCount,
                recoveredExisting: true,
              }),
              outputSnippet: `Recovered ${splitCheck.existingChunkCount} existing chunks.`,
              searchResults: [],
            },
            "ingestionNode",
          );
        }
      }
    }

    console.log(
      `[IngestionGraph: splitIntoChunks] ${splitCheck.existingChunkCount} chunks already persisted for ingestion "${state.ingestionId}". Skipping duplicate split.`,
    );

    // Return the existing chunk count and release extracted documents from graph state.
    return {
      extractedDocuments: undefined,
      totalChunks: splitCheck.existingChunkCount,
    };
  }

  // Get extracted documents from the previous graph node.
  const docsToSplit = state.extractedDocuments;

  // Stop execution if extracted documents are unavailable.
  if (!docsToSplit || docsToSplit.length === 0) {
    throw new Error(
      `Cannot split chunks for ingestion "${state.ingestionId}": extracted documents are missing in memory.`,
    );
  }

  // Execute chunk splitting with MongoDB execution tracking.
  const splitResult = await runTrackedStep(
    state.ingestionId,
    "splitIntoChunks",
    state.workerId,
    async () => {
      const pastedDocuments = docsToSplit.filter(
        (document) => document.metadata.source === "pasted-content",
      );
      const uploadedDocuments = docsToSplit.filter(
        (document) => document.metadata.source !== "pasted-content",
      );

      let chunks: Document<ChunkMetadata>[] = [];

      // Uploaded files retain LangChain document metadata and splitting behavior.
      if (uploadedDocuments.length > 0) {
        chunks.push(
          ...(await deps.textSplitter.splitDocuments(uploadedDocuments)),
        );
      }

      // Large pasted text uses splitText directly, without an intermediate
      // uploaded-file loader or object-storage dependency.
      if (pastedDocuments.length > 0 && deps.textSplitter.splitText) {
        for (const pastedDocument of pastedDocuments) {
          const pastedChunks = await deps.textSplitter.splitText(
            pastedDocument.pageContent,
          );

          chunks.push(
            ...pastedChunks.map(
              (pageContent) =>
                new Document<ChunkMetadata>({
                  pageContent,
                  metadata: {
                    ...pastedDocument.metadata,
                    chunkIndex: chunks.length + 1,
                    totalChunks: 0,
                    characterCount: pageContent.length,
                  },
                }),
            ),
          );
        }
      } else if (pastedDocuments.length > 0) {
        // Fallback for injected splitters that implement splitDocuments only.
        chunks.push(
          ...(await deps.textSplitter.splitDocuments(pastedDocuments)),
        );
      }

      // Ensure that the text splitter generated at least one chunk.
      if (chunks.length === 0) {
        throw new Error("Text splitter produced 0 chunks.");
      }

      chunks = chunks.map(
        (chunk, index) =>
          new Document<ChunkMetadata>({
            pageContent: chunk.pageContent,
            metadata: {
              ...chunk.metadata,
              chunkIndex: index + 1,
              totalChunks: chunks.length,
              characterCount: chunk.pageContent.length,
            },
          }),
      );
      const totalPastedChunks = chunks.filter(
        (chunk) => chunk.metadata.source === "pasted-content",
      ).length;

      // Convert generated chunks into MongoDB ChunkStorage records.
      const chunkInputs: CreateChunkStorageInput[] = chunks.map(
        (chunk, index) => {

          // Generate a deterministic ID using document ID, version, and chunk index.
          // This helps identify the same chunk across retries.
          const chunkId = buildDeterministicChunkId(
            state.documentId,
            state.documentVersion,
            index,
          );

          return {
            ingestionId: state.ingestionId,
            documentId: state.documentId,
            documentVersion: state.documentVersion,
            chunkIndex: index,
            chunkId,
            chunkText: chunk.pageContent,
            metadata: chunk.metadata,
          };
        },
      );

      // Persist all chunks inside a MongoDB transaction.
      const insertedCount = await deps.runTransaction(async (dbSession) => {

        // Check whether chunks already exist within the current transaction.
        const existingInTx =
          await deps.chunkStorageRepo.countByIngestionId(
            state.ingestionId,
            dbSession,
          );

        // Reuse existing chunks or insert all generated chunks atomically.
        const count =
          existingInTx > 0
            ? existingInTx
            : await deps.chunkStorageRepo.insertAllInTransaction(
                chunkInputs,
                dbSession,
              );

        // Mark the splitting step completed within the same transaction.
        // This keeps chunk persistence and execution tracking consistent.
        if (config.trackExecutionSteps) {
          await deps.executionRepo.completeStep(
            state.ingestionId,
            "splitIntoChunks",
            state.workerId,
            {
              result: JSON.stringify({
                totalChunks: count,
                totalPastedChunks,
                documentId: state.documentId,
                documentVersion: state.documentVersion,
              }),
              outputSnippet: `Atomically persisted ${count} chunks into ChunkStorage.`,
              searchResults: [],
            },
            "ingestionNode",
            dbSession,
          );
        }

        return count;
      });

      // Return the number of successfully persisted chunks and execution metadata.
      return {
        output: { insertedCount, totalPastedChunks },
        result: { totalChunks: insertedCount, totalPastedChunks },
        outputSnippet: `Atomically persisted ${insertedCount} chunks into ChunkStorage.`,
      };
    },
    deps,
    config,
    { skipCompleteUpdate: true },
  );

  // Pass the chunk count to the next node and release extracted documents from state.
  return {
    extractedDocuments: undefined,
    totalChunks: splitResult.insertedCount,
    totalPastedChunks: splitResult.totalPastedChunks,
  };
}
