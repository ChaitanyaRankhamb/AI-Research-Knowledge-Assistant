
import type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
} from "../../ingestion-graph.types";
import {
  hasSplitCompleted,
  performExtractionInMemory,
  runTrackedStep,
} from "./ingestion-node.helpers.js";

// Extracts document content before the chunking process begins.
export async function extractDocumentNode(
  state: IngestionGraphStateType,
  deps: IngestionGraphDependencies,
  config: Required<IngestionGraphConfig>,
): Promise<Partial<IngestionGraphStateType>> {

  // Check MongoDB to determine whether chunks have already been created.
  const splitCheck = await hasSplitCompleted(state.ingestionId, deps, config);

  // If chunks already exist, skip extraction to avoid processing the document again.
  if (splitCheck.completed) {
    console.log(
      `[IngestionGraph: extractDocument] Chunks already exist (${splitCheck.existingChunkCount}) for ingestion "${state.ingestionId}". Skipping extraction.`,
    );
    return {
      extractedDocuments: undefined,
      totalChunks: splitCheck.existingChunkCount,
    };
  }

  // If extraction was completed previously, re-extract the document in memory.
  // This is necessary because extracted documents are not persisted in MongoDB.
  if (splitCheck.extractCompleted) {
    console.log(
      `[IngestionGraph: extractDocument] Step already completed on prior attempt, re-extracting in memory for splitIntoChunks...`,
    );
    const extractedDocuments = await performExtractionInMemory(state, deps);
    return {
      extractedDocuments,
      totalLoadedDocs: extractedDocuments.length,
    };
  }

  // Execute extraction with MongoDB step tracking.
  // The result and execution status are saved for monitoring and recovery.
  const extractedDocuments = await runTrackedStep(
    state.ingestionId,
    "extractDocument",
    state.workerId,
    async () => {
      // Extract text and convert it into LangChain Document objects.
      const docs = await performExtractionInMemory(state, deps);
      return {
        output: docs,
        // Store extraction metadata for execution tracking.
        result: {
          totalLoadedDocs: docs.length,
          fileName: state.fileName,
        },
        // Store a short description of the completed operation.
        outputSnippet: `Extracted ${docs.length} document section(s) from "${state.fileName}".`,
      };
    },
    deps,
    config,
  );

  // Return extracted documents and their count to the next graph node.
  return {
    extractedDocuments,
    totalLoadedDocs: extractedDocuments.length,
  };
}
