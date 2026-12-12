
/**
 * Normalized web search result shared across all search provider adapters.
 * Every provider returns results in this common format.
 */
export interface WebSearchResult {
  title: string;
  url: string;
  content: string;
  score?: number;
}

/**
 * Provider-agnostic options for executing a web search query.
 * These options are independent of the search provider.
 */
export interface WebSearchOptions {
  maxResults?: number;
}

/**
 * Port interface decoupling research workflows from specific web search providers.
 * Any search provider must implement this contract.
 */
export interface WebSearchPort {
  /** Human-readable provider identifier used in logs and error reports. */
  readonly providerName: string;

  /** Executes a web search and returns normalized results. */
  search(query: string, options?: WebSearchOptions): Promise<WebSearchResult[]>;
}
