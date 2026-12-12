
import { tavily } from "@tavily/core";
import dotenv from "dotenv";
import type {
  WebSearchOptions,
  WebSearchPort,
  WebSearchResult,
} from "./web-search.port";

dotenv.config();

/**
 * Web search adapter backed by the Tavily Search API.
 * Implements the WebSearchPort interface to connect Tavily with the research workflow.
 * Skips live search when no API key is configured and rethrows API failures
 * so the calling research step can be marked failed and retried.
 */
export class TavilySearchAdapter implements WebSearchPort {
  public readonly providerName = "Tavily";

  // Stores the Tavily client and API key used to initialize it.
  private client: ReturnType<typeof tavily> | null = null;
  private apiKey: string | undefined;

  constructor() {
    this.initClient();
  }

  // Initializes the Tavily client using the API key from environment variables.
  private initClient(): void {
    this.apiKey = process.env.TAVILY_API_KEY?.trim();
    if (!this.apiKey) {
      this.client = null;
      return;
    }

    try {
      this.client = tavily({ apiKey: this.apiKey });
    } catch (err) {
      console.warn(
        "[TavilySearchAdapter] Could not initialize Tavily client:",
        err,
      );
      this.client = null;
    }
  }

  // Re-initialize the client if TAVILY_API_KEY changed at runtime.
  private getClient(): ReturnType<typeof tavily> | null {
    const currentKey = process.env.TAVILY_API_KEY?.trim();
    if (currentKey && currentKey !== this.apiKey) {
      this.initClient();
    }
    return this.client;
  }

  // Implements the search method defined by WebSearchPort.
  public async search(
    query: string,
    options?: WebSearchOptions,
  ): Promise<WebSearchResult[]> {
    // Remove extra whitespace and skip empty search queries.
    const cleanQuery = query?.trim();
    if (!cleanQuery) return [];

    // Use the provided result limit or default to three results.
    const maxResults = options?.maxResults ?? 3;
    const client = this.getClient();

    // Skip live search when Tavily credentials are unavailable.
    if (!client || !this.apiKey) {
      console.warn(
        `[TavilySearchAdapter] TAVILY_API_KEY not configured. Skipping live web search for: "${cleanQuery}". Set TAVILY_API_KEY in backend/.env to enable live web search.`,
      );
      return [];
    }

    try {
      console.log(
        `[TavilySearchAdapter] Querying Tavily: "${cleanQuery}" (maxResults: ${maxResults})...`,
      );

      // Send the search request to the Tavily API.
      const response = await client.search(cleanQuery, {
        maxResults,
        searchDepth: "basic",
        includeAnswer: false,
      });

      // Return an empty array if the response has no valid results.
      if (!response || !Array.isArray(response.results)) {
        return [];
      }

      // Normalize Tavily results into the shared WebSearchResult DTO.
      const results: WebSearchResult[] = response.results.map((r: any) => ({
        title: r.title || "Untitled Web Source",
        url: r.url || "",
        content: r.content || "",
        score: typeof r.score === "number" ? r.score : undefined,
      }));

      console.log(
        `[TavilySearchAdapter] Retrieved ${results.length} results for: "${cleanQuery}"`,
      );
      return results;
    } catch (error: unknown) {
      // Log the provider error and rethrow it for the calling workflow to handle.
      console.error(
        `[TavilySearchAdapter] Search error for query "${cleanQuery}":`,
        error instanceof Error ? error.message : error,
      );
      throw error;
    }
  }
}

// Creates the default Tavily adapter instance for the application.
export const tavilySearchAdapter = new TavilySearchAdapter();
