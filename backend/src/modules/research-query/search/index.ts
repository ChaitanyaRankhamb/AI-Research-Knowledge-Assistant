
import { tavilySearchAdapter } from "./tavily-search.adapter";
import type { WebSearchPort } from "./web-search.port";

// Export the adapter and its shared instance for other modules.
export { TavilySearchAdapter, tavilySearchAdapter } from "./tavily-search.adapter";

// Export the shared port types for provider-independent usage.
export type {
  WebSearchOptions,
  WebSearchPort,
  WebSearchResult,
} from "./web-search.port";

// Default web search provider bound at the search module boundary.
// Other modules depend on WebSearchPort instead of Tavily directly.
export const webSearchProvider: WebSearchPort = tavilySearchAdapter;
