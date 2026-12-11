
import { buildDeterministicQdrantPointId } from "../../../../../database/mongo/chunk-storage/chunkStorageModelRepo";
import { AppError } from "../../../../../Error/appError";
import type { VectorDocumentRecord } from "../../../langchain/vector-store/vector-document.model";
import type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
} from "../../ingestion-graph";
import { runTrackedStep } from "./ingestion-node.helpers.js";

// Stores embedded chunks in Qdrant and updates their storage status in MongoDB.
export async function storeInQdrantNode(
  state: IngestionGraphStateType,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
): Promise<Partial<IngestionGraphStateType>> {

  // Get the current embedding and Qdrant storage progress from MongoDB.
  const initialSummary = await deps.chunkStorageRepo.getStatusSummary(
    state.ingestionId,
  );

  // Skip Qdrant storage when all chunks are already embedded and persisted.
  if (
    initialSummary.totalChunks > 0 &&
    initialSummary.incompleteEmbeddings === 0 &&
    initialSummary.incompleteStorage === 0
  ) {

    // Update execution tracking if storage was completed in a previous attempt.
    if (config.trackExecutionSteps) {
      const steps = await deps.executionRepo.getSteps(
        state.ingestionId,
        "ingestionNode",
      );
      const qdrantStep = steps.find((s) => s.stepId === "storeInQdrant");

      if (qdrantStep && qdrantStep.status !== "completed") {
        // Claim the step before marking it as completed.
        const claimed = await deps.executionRepo.claimStep(
          state.ingestionId,
          "storeInQdrant",
          state.workerId,
          "ingestionNode",
        );

        if (claimed) {
          // Record that all chunks were already stored in Qdrant.
          await deps.executionRepo.completeStep(
            state.ingestionId,
            "storeInQdrant",
            state.workerId,
            {
              result: JSON.stringify({
                totalChunks: initialSummary.totalChunks,
                skippedCompleted: true,
              }),
              outputSnippet: `All ${initialSummary.totalChunks} chunks already persisted in Qdrant.`,
              searchResults: [],
            },
            "ingestionNode",
          );
        }
      }
    }

    // Return the existing chunk count and mark ingestion as completed.
    return {
      totalChunks: initialSummary.totalChunks,
      ingestionStatus: "completed",
    };
  }

  // Execute Qdrant storage with MongoDB execution tracking.
  const totalStored = await runTrackedStep(
    state.ingestionId,
    "storeInQdrant",
    state.workerId,
    async () => {
      let persistedCount = 0;

      // Process chunks in batches until all embeddings are stored in Qdrant.
      while (true) {

        // Claim pending chunks so that only one worker processes a batch at a time.
        const claimedBatch =
          await deps.chunkStorageRepo.claimChunksForStorage(
            state.ingestionId,
            state.workerId,
            config.qdrantBatchSize,
            config.chunkLeaseMs,
          );

        // Check overall progress when no chunks could be claimed.
        if (claimedBatch.length === 0) {
          const summary = await deps.chunkStorageRepo.getStatusSummary(
            state.ingestionId,
          );

          // Stop when all embeddings and Qdrant storage operations are completed.
          if (
            summary.incompleteEmbeddings === 0 &&
            summary.incompleteStorage === 0
          ) {
            break;
          }

          // Check whether another worker currently owns the storage chunks.
          const activeLease = await deps.chunkStorageRepo.hasActiveLease(
            state.ingestionId,
            "storage",
          );

          if (activeLease) {
            throw new AppError(
              `Qdrant storage chunks for "${state.ingestionId}" are currently leased by another worker.`,
              409,
            );
          }

          // Qdrant storage cannot continue until all chunks have embeddings.
          if (summary.incompleteEmbeddings > 0) {
            throw new Error(
              `Cannot complete Qdrant storage while ${summary.incompleteEmbeddings} chunk(s) still lack embeddings.`,
            );
          }

          // Retry claiming chunks when no active lease exists.
          continue;
        }

        // Collect claimed chunk IDs for releasing their leases if storage fails.
        const claimedIds = claimedBatch.map((c) => c.chunkId);

        try {
          // Convert MongoDB chunk records into Qdrant vector records.
          const records: VectorDocumentRecord[] = claimedBatch.map((chunk) => {

            // Ensure every chunk has a valid embedding before storing it.
            if (!chunk.embedding || chunk.embedding.length === 0) {
              throw new Error(
                `Chunk "${chunk.chunkId}" is missing a valid embedding vector.`,
              );
            }

            return {
              // Generate a deterministic Qdrant point ID to avoid duplicate points during retries.
              id: buildDeterministicQdrantPointId(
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

          // Store the vector records in Qdrant.
          await deps.vectorStore.storeRecords(records);

          // Mark successfully stored chunks as completed in MongoDB.
          const modified =
            await deps.chunkStorageRepo.markStorageCompleted(
              state.ingestionId,
              state.workerId,
              claimedIds,
            );

          // Detect whether the worker lost ownership of any claimed chunks.
          if (modified !== claimedBatch.length) {
            throw new AppError(
              `Lost Qdrant storage lease while updating status for ingestion "${state.ingestionId}".`,
              409,
            );
          }

          // Track the number of chunks successfully stored in this attempt.
          persistedCount += modified;
        } catch (error: unknown) {
          // Release claimed chunks so another worker can retry them.
          await deps.chunkStorageRepo.releaseStorageLeases(
            state.ingestionId,
            state.workerId,
            claimedIds,
          );
          throw error;
        }
      }

      // Fetch the final ingestion progress from MongoDB.
      const finalSummary = await deps.chunkStorageRepo.getStatusSummary(
        state.ingestionId,
      );

      // Ensure every chunk has an embedding and is successfully stored in Qdrant.
      if (
        finalSummary.totalChunks === 0 ||
        finalSummary.incompleteEmbeddings > 0 ||
        finalSummary.incompleteStorage > 0
      ) {
        throw new Error(
          `Ingestion "${state.ingestionId}" is incomplete (total=${finalSummary.totalChunks}, incompleteEmbeddings=${finalSummary.incompleteEmbeddings}, incompleteStorage=${finalSummary.incompleteStorage}).`,
        );
      }

      // Return storage statistics for MongoDB execution tracking.
      return {
        output: finalSummary.totalChunks,
        result: {
          totalChunks: finalSummary.totalChunks,
          newlyStoredInQdrant: persistedCount,
        },
        outputSnippet: `Persisted ${finalSummary.totalChunks} chunks in Qdrant (${persistedCount} in this attempt).`,
      };
    },
    deps,
    config,
  );

  // Pass the total chunk count forward and mark ingestion as completed.
  return {
    totalChunks: totalStored,
    ingestionStatus: "completed",
  };
}
