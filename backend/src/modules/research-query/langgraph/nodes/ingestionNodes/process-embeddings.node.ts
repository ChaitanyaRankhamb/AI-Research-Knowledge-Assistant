
import { AppError } from "../../../../../Error/appError";
import type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
} from "../../ingestion-graph.types";
import { runTrackedStep } from "./ingestion-node.helpers.js";

// Generates and saves embeddings for chunks that have not been processed yet.
export async function processEmbeddingsNode(
  state: IngestionGraphStateType,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
): Promise<Partial<IngestionGraphStateType>> {

  // Get the current embedding progress of all chunks from MongoDB.
  const initialSummary = await deps.chunkStorageRepo.getStatusSummary(
    state.ingestionId,
  );

  // Skip embedding generation when every chunk already has an embedding.
  if (
    initialSummary.totalChunks > 0 &&
    initialSummary.incompleteEmbeddings === 0
  ) {
    // Update the execution step if embeddings were completed in a previous attempt.
    if (config.trackExecutionSteps) {
      const steps = await deps.executionRepo.getSteps(
        state.ingestionId,
        "ingestionNode",
      );
      const embedStep = steps.find((s) => s.stepId === "processEmbeddings");

      if (embedStep && embedStep.status !== "completed") {
        // Claim the step before marking it as completed.
        const claimed = await deps.executionRepo.claimStep(
          state.ingestionId,
          "processEmbeddings",
          state.workerId,
          "ingestionNode",
        );

        if (claimed) {
          // Record that all embeddings were already generated in a previous attempt.
          await deps.executionRepo.completeStep(
            state.ingestionId,
            "processEmbeddings",
            state.workerId,
            {
              result: JSON.stringify({
                totalChunks: initialSummary.totalChunks,
                skippedCompleted: true,
              }),
              outputSnippet: `All ${initialSummary.totalChunks} chunk embeddings already completed.`,
              searchResults: [],
            },
            "ingestionNode",
          );
        }
      }
    }

    // Return the existing chunk count without generating embeddings again.
    return { totalChunks: initialSummary.totalChunks };
  }

  // Execute embedding generation with MongoDB execution tracking.
  const totalEmbedded = await runTrackedStep(
    state.ingestionId,
    "processEmbeddings",
    state.workerId,
    async () => {
      let processedCount = 0;

      // Keep processing batches until all chunks have embeddings.
      while (true) {
        // Atomically claim pending chunks so another worker cannot process the same batch.
        const claimedBatch =
          await deps.chunkStorageRepo.claimChunksForEmbedding(
            state.ingestionId,
            state.workerId,
            config.embeddingBatchSize,
            config.chunkLeaseMs,
          );

        // No chunks were claimed, so check whether processing is actually complete.
        if (claimedBatch.length === 0) {
          const summary = await deps.chunkStorageRepo.getStatusSummary(
            state.ingestionId,
          );

          // Exit when no chunks are waiting for embeddings.
          if (summary.incompleteEmbeddings === 0) {
            break;
          }

          // Check whether another worker currently owns the remaining chunks.
          const activeLease = await deps.chunkStorageRepo.hasActiveLease(
            state.ingestionId,
            "embedding",
          );

          if (activeLease) {
            throw new AppError(
              `Embedding chunks for "${state.ingestionId}" are currently leased by another worker.`,
              409,
            );
          }

          // Retry claiming chunks when no active lease exists.
          continue;
        }

        // Collect claimed chunk IDs for lease release if processing fails.
        const claimedIds = claimedBatch.map((c) => c.chunkId);

        try {
          // Extract chunk text and generate embeddings in a single batch.
          const texts = claimedBatch.map((c) => c.chunkText);
          const vectors = await deps.embeddingService.embedBatch(texts);

          // Ensure that every chunk received exactly one embedding vector.
          if (vectors.length !== claimedBatch.length) {
            throw new Error(
              `Embedding count mismatch: expected ${claimedBatch.length}, received ${vectors.length}.`,
            );
          }

          // Pair each generated embedding with its corresponding chunk ID.
          const updates = claimedBatch.map((chunk, idx) => ({
            chunkId: chunk.chunkId,
            embedding: vectors[idx],
          }));

          // Save embeddings in MongoDB and mark the corresponding chunks as completed.
          const modified =
            await deps.chunkStorageRepo.saveEmbeddingsCompleted(
              state.ingestionId,
              state.workerId,
              updates,
            );

          // Detect whether the worker lost ownership of any claimed chunks.
          if (modified !== claimedBatch.length) {
            throw new AppError(
              `Lost embedding lease while saving batch for ingestion "${state.ingestionId}".`,
              409,
            );
          }

          // Track the number of chunks successfully embedded in this attempt.
          processedCount += modified;

          // Optionally wait before processing the next batch to control API usage.
          if (config.embeddingBatchDelayMs > 0) {
            await new Promise((resolve) =>
              setTimeout(resolve, config.embeddingBatchDelayMs),
            );
          }
        } catch (error: unknown) {
          // Release claimed chunks so another worker can retry them.
          await deps.chunkStorageRepo.releaseEmbeddingLeases(
            state.ingestionId,
            state.workerId,
            claimedIds,
          );
          throw error;
        }
      }

      // Verify that all chunks have successfully completed embedding generation.
      const finalSummary = await deps.chunkStorageRepo.getStatusSummary(
        state.ingestionId,
      );

      if (
        finalSummary.totalChunks === 0 ||
        finalSummary.incompleteEmbeddings > 0
      ) {
        throw new Error(
          `Embedding stage finished with ${finalSummary.incompleteEmbeddings} incomplete chunk(s).`,
        );
      }

      // Return embedding statistics for execution tracking.
      return {
        output: finalSummary.totalChunks,
        result: {
          totalChunks: finalSummary.totalChunks,
          newlyEmbeddedChunks: processedCount,
        },
        outputSnippet: `Completed embeddings for ${finalSummary.totalChunks} chunks (${processedCount} in this attempt).`,
      };
    },
    deps,
    config,
  );

  // Pass the total chunk count to the next ingestion node.
  return { totalChunks: totalEmbedded };
}
