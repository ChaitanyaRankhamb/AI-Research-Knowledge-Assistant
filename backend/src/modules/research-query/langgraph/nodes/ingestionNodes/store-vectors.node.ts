
import { AppError } from "../../../../../Error/appError";
import {
  buildDeterministicPointId,
  type VectorDocumentRecord,
} from "../../../langchain/vector-store";
import type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
} from "../../ingestion-graph.types";
import { runTrackedStep } from "./ingestion-node.helpers.js";

// Keep persisted step ID compatible with existing MongoDB ResearchExecution records.
const STORAGE_STEP_ID = "storeInQdrant" as const;

// Persists embedded chunks into the configured VectorStorePort and updates MongoDB status.
export async function storeVectorsNode(
  state: IngestionGraphStateType,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
): Promise<Partial<IngestionGraphStateType>> {
  // Get the vector database provider name for logging.
  const storeName = deps.vectorStore.providerName ?? "vector store";

  // Check the current embedding and storage progress of all chunks.
  const initialSummary = await deps.chunkStorageRepo.getStatusSummary(
    state.ingestionId,
  );

  // Skip storage when all chunks are already embedded and persisted.
  if (
    initialSummary.totalChunks > 0 &&
    initialSummary.incompleteEmbeddings === 0 &&
    initialSummary.incompleteStorage === 0
  ) {
    // Synchronize MongoDB execution tracking if storage was already completed.
    if (config.trackExecutionSteps) {
      const steps = await deps.executionRepo.getSteps(
        state.ingestionId,
        "ingestionNode",
      );
      const storageStep = steps.find((s) => s.stepId === STORAGE_STEP_ID);

      if (storageStep && storageStep.status !== "completed") {
        // Claim the execution step before marking it as completed.
        const claimed = await deps.executionRepo.claimStep(
          state.ingestionId,
          STORAGE_STEP_ID,
          state.workerId,
          "ingestionNode",
        );

        if (claimed) {
          // Record that all vectors were already persisted.
          await deps.executionRepo.completeStep(
            state.ingestionId,
            STORAGE_STEP_ID,
            state.workerId,
            {
              result: JSON.stringify({
                totalChunks: initialSummary.totalChunks,
                skippedCompleted: true,
              }),
              outputSnippet: `All ${initialSummary.totalChunks} chunks already persisted in ${storeName}.`,
              searchResults: [],
            },
            "ingestionNode",
          );
        }
      }
    }

    // Return the existing completed ingestion status without storing again.
    return {
      totalChunks: initialSummary.totalChunks,
      ingestionStatus: "completed",
    };
  }

  // Execute vector storage as a tracked step with execution status handling.
  const totalStored = await runTrackedStep(
    state.ingestionId,
    STORAGE_STEP_ID,
    state.workerId,
    async () => {
      let persistedCount = 0;

      // Process pending chunks in batches until storage is complete.
      while (true) {
        // Claim pending chunks so only one worker persists each batch at a time.
        const claimedBatch =
          await deps.chunkStorageRepo.claimChunksForStorage(
            state.ingestionId,
            state.workerId,
            config.qdrantBatchSize,
            config.chunkLeaseMs,
          );

        // Check whether all chunks are completed or another worker holds a lease.
        if (claimedBatch.length === 0) {
          const summary = await deps.chunkStorageRepo.getStatusSummary(
            state.ingestionId,
          );

          if (
            summary.incompleteEmbeddings === 0 &&
            summary.incompleteStorage === 0
          ) {
            break;
          }

          // Avoid processing chunks currently claimed by another worker.
          const activeLease = await deps.chunkStorageRepo.hasActiveLease(
            state.ingestionId,
            "storage",
          );

          if (activeLease) {
            throw new AppError(
              `Vector storage chunks for "${state.ingestionId}" are currently leased by another worker.`,
              409,
            );
          }

          // Storage cannot continue until all chunks have embeddings.
          if (summary.incompleteEmbeddings > 0) {
            throw new Error(
              `Cannot complete vector storage while ${summary.incompleteEmbeddings} chunk(s) still lack embeddings.`,
            );
          }

          continue;
        }

        // Collect chunk IDs so their leases can be updated together.
        const claimedIds = claimedBatch.map((c) => c.chunkId);

        try {
          // Convert claimed chunks into records accepted by the vector store.
          const records: VectorDocumentRecord[] = claimedBatch.map((chunk) => {
            if (!chunk.embedding || chunk.embedding.length === 0) {
              throw new Error(
                `Chunk "${chunk.chunkId}" is missing a valid embedding vector.`,
              );
            }

            return {
              // Deterministic point ID prevents duplicate vectors across retry attempts.
              id: buildDeterministicPointId(
                `${chunk.ingestionId}:${chunk.chunkId}`,
              ),
              documentId: chunk.documentId,
              ingestionId: chunk.ingestionId,
              chunkId: chunk.chunkId,
              chunkIndex: chunk.chunkIndex,
              documentVersion: chunk.documentVersion,
              text: chunk.chunkText,
              vector: chunk.embedding,
              metadata: chunk.metadata,
              createdAt: chunk.createdAt ?? new Date(),
            };
          });

          // Persist the batch of embedded chunks in Qdrant.
          await deps.vectorStore.storeRecords(records);

          // Mark the stored chunks as completed in MongoDB.
          const modified =
            await deps.chunkStorageRepo.markStorageCompleted(
              state.ingestionId,
              state.workerId,
              claimedIds,
            );

          // Verify that this worker still owns all claimed chunk leases.
          if (modified !== claimedBatch.length) {
            throw new AppError(
              `Lost vector storage lease while updating status for ingestion "${state.ingestionId}".`,
              409,
            );
          }

          // Track the number of vectors successfully persisted in this attempt.
          persistedCount += modified;
        } catch (error: unknown) {
          // Release claimed chunks if storage or status updating fails.
          await deps.chunkStorageRepo.releaseStorageLeases(
            state.ingestionId,
            state.workerId,
            claimedIds,
          );
          throw error;
        }
      }

      // Verify that every chunk has been embedded and persisted successfully.
      const finalSummary = await deps.chunkStorageRepo.getStatusSummary(
        state.ingestionId,
      );

      if (
        finalSummary.totalChunks === 0 ||
        finalSummary.incompleteEmbeddings > 0 ||
        finalSummary.incompleteStorage > 0
      ) {
        throw new Error(
          `Ingestion "${state.ingestionId}" is incomplete (total=${finalSummary.totalChunks}, incompleteEmbeddings=${finalSummary.incompleteEmbeddings}, incompleteStorage=${finalSummary.incompleteStorage}).`,
        );
      }

      // Return the final storage count and execution tracking details.
      return {
        output: finalSummary.totalChunks,
        result: {
          totalChunks: finalSummary.totalChunks,
          newlyStoredVectors: persistedCount,
        },
        outputSnippet: `Persisted ${finalSummary.totalChunks} chunks in ${storeName} (${persistedCount} in this attempt).`,
      };
    },
    deps,
    config,
  );

  // Update LangGraph state after successful vector storage.
  return {
    totalChunks: totalStored,
    ingestionStatus: "completed",
  };
}

// Keep previous export symbol available for callers referencing the legacy name.
export const storeInQdrantNode = storeVectorsNode;
