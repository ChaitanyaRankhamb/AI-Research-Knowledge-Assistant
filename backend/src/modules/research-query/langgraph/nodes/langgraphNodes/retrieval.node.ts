
import {
  vectorStoreService,
  type VectorStoreService,
} from "../../../langchain/vector-store/vector-store.service";
import type { ResearchStateType } from "../../../research-state";
import { logWorkflowError, WorkflowError } from "../../../../../utils/api-error-handler";

// Retrieves relevant document chunks from Qdrant based on the research query.
export async function retrievalNode(
  state: ResearchStateType,
  vectorStore: VectorStoreService = vectorStoreService,
): Promise<Partial<ResearchStateType>> {
  // Get the document ID to restrict retrieval to the uploaded document.
  const documentId = state.document?.documentId;
  console.log(
    `[LangGraph Node: retrievalNode] Retrieving relevant chunks for query: "${state.query}" (documentId: ${documentId || "global"})...`,
  );

  // Use the query or available document information to build a search query.
  const searchQuery =
    state.query?.trim() ||
    state.document?.content?.slice(0, 500) ||
    state.document?.fileName ||
    "Analyze the supplied document.";

  // Apply a document filter when a document ID is available.
  const filter = documentId ? { documentId } : undefined;
  let matches;
  try {
    // Search Qdrant for the five most relevant chunks.
    matches = await vectorStore.searchSimilar(searchQuery, 5, filter);
  } catch (error: unknown) {
    // Log retrieval details and wrap the error for workflow handling.
    const formatted = logWorkflowError("retrievalNode", error, {
      query: state.query,
      documentId,
      documentFileName: state.document?.fileName,
    });
    throw new WorkflowError(formatted);
  }

  // Format retrieved chunks with their page and source information.
  const retrievedChunks = matches.map((match, index) => {
    const pageInfo = match.metadata.page
      ? `Page ${match.metadata.page}`
      : "Page unavailable";
    const sourceInfo = match.metadata.source
      ? `, Source: ${match.metadata.source}`
      : "";

    return `[Evidence #${index + 1}, ${pageInfo}${sourceInfo}]:\n${match.pageContent.trim()}`;
  });

  console.log(
    `[LangGraph Node: retrievalNode] Retrieved ${retrievedChunks.length} matching chunk(s) from Qdrant.`,
  );

  // Store the retrieved evidence in LangGraph state.
  return { retrievedChunks };
}
