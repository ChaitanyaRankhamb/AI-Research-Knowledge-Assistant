import { qdrantVectorStoreAdapter } from "./qdrant-vector-store.adapter";
import type { VectorStorePort } from "./vector-store.port";

// Export the utility for generating consistent Qdrant point IDs.
export { buildDeterministicPointId } from "./vector-id.utils";

// Export the Qdrant adapter, its shared instance, and configuration type.
export {
  QdrantVectorStoreAdapter,
  qdrantVectorStoreAdapter,
  type QdrantVectorStoreOptions,
} from "./qdrant-vector-store.adapter";

// Export the provider-independent vector store interface and result type.
export type { VectorStorePort, VectorStoreResult } from "./vector-store.port";

// Export the document schema and types used for storing and retrieving vectors.
export {
  VectorDocumentRecordSchema,
  type VectorDocumentRecord,
  type VectorSearchFilter,
  type VectorSearchResult,
} from "./vector-document.model";

// Default vector store provider bound at the module boundary (swappable per environment).
// Other modules depend on VectorStorePort instead of directly depending on Qdrant.
export const vectorStoreProvider: VectorStorePort = qdrantVectorStoreAdapter;