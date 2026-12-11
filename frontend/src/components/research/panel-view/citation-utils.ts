import type { ResearchSessionMessage } from "@/components/api/research-sessions.api";
import type { WebSearchResult } from "@/components/api/research-query.api";

export interface SourceListItem {
  id: string;
  kind: "web" | "document";
  index?: number;
  title: string;
  domain?: string;
  url?: string;
  snippet?: string;
  score?: number;
}

/**
 * Extracts a clean hostname without "www." for compact source labels and favicons.
 */
export function extractDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * Returns a Google S2 favicon URL when the provided URL or domain has a valid host.
 */
export function getFaviconUrl(urlOrDomain: string): string | null {
  const domain = extractDomain(urlOrDomain).trim();
  if (!domain || !domain.includes(".") || /\s/.test(domain)) {
    return null;
  }
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`;
}

/**
 * Extracts markdown inline links `[label](https://...)` outside fenced/inline code
 * as fallback web sources for legacy messages without stored `sources`.
 */
function extractMarkdownLinks(markdown: string): WebSearchResult[] {
  if (!markdown) return [];

  const found: WebSearchResult[] = [];
  const seenUrls = new Set<string>();
  const cleaned = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, "");
  const linkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

  for (const match of cleaned.matchAll(linkRegex)) {
    const title = match[1].trim();
    const url = match[2].trim();
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    found.push({
      title: title || extractDomain(url),
      url,
      content: "",
    });
  }

  return found;
}

/**
 * Builds indexed citation lookup maps and deduplicated source list for the UI.
 */
export function buildMessageSources(params: {
  content: string;
  sources?: ResearchSessionMessage["sources"];
  searchResults?: WebSearchResult[];
  retrievedChunks?: string[];
}): {
  webByIndex: Map<number, SourceListItem>;
  evidenceByIndex: Map<number, SourceListItem>;
  uniqueSources: SourceListItem[];
} {
  const webByIndex = new Map<number, SourceListItem>();
  const evidenceByIndex = new Map<number, SourceListItem>();
  const uniqueSources: SourceListItem[] = [];
  const seenWebUrls = new Set<string>();

  const storedSources = params.sources || [];

  for (const src of storedSources) {
    if (src.url?.trim()) {
      const url = src.url.trim();
      const idxMatch = /^web-(\d+)$/.exec(src.sourceId);
      const index = idxMatch ? Number(idxMatch[1]) : undefined;
      const item: SourceListItem = {
        id: src.sourceId,
        kind: "web",
        index,
        title: src.title?.trim() || extractDomain(url),
        domain: extractDomain(url),
        url,
        snippet: src.snippet?.trim(),
        score: src.retrievalScore,
      };
      if (index !== undefined) {
        webByIndex.set(index, item);
      }
      if (!seenWebUrls.has(url)) {
        seenWebUrls.add(url);
        uniqueSources.push(item);
      }
    } else if (src.snippet?.trim() || src.title?.trim()) {
      const idxMatch = /^(?:evidence|chunk)-(\d+)$/.exec(src.sourceId);
      const index = idxMatch ? Number(idxMatch[1]) : undefined;
      const item: SourceListItem = {
        id: src.sourceId,
        kind: "document",
        index,
        title: src.title?.trim() || "Document Evidence",
        snippet: src.snippet?.trim(),
        score: src.retrievalScore,
      };
      if (index !== undefined) {
        evidenceByIndex.set(index, item);
      }
      uniqueSources.push(item);
    }
  }

  // Fallback for live executions or older sessions where `sources` array is empty.
  if (storedSources.length === 0) {
    const searchResults = params.searchResults || [];
    for (const [i, src] of searchResults.entries()) {
      const url = src.url?.trim();
      if (!url) continue;
      const idxMatch = src.sourceId ? /^web-(\d+)$/.exec(src.sourceId) : null;
      const index = idxMatch ? Number(idxMatch[1]) : i + 1;
      const item: SourceListItem = {
        id: src.sourceId || `web-${index}`,
        kind: "web",
        index,
        title: src.title?.trim() || extractDomain(url),
        domain: extractDomain(url),
        url,
        snippet: src.content?.trim(),
        score: src.score,
      };
      webByIndex.set(index, item);
      if (!seenWebUrls.has(url)) {
        seenWebUrls.add(url);
        uniqueSources.push(item);
      }
    }

    const chunks = params.retrievedChunks || [];
    for (const [i, chunk] of chunks.entries()) {
      const text = chunk?.trim();
      if (!text) continue;
      const index = i + 1;
      const item: SourceListItem = {
        id: `evidence-${index}`,
        kind: "document",
        index,
        title: `Document Evidence #${index}`,
        snippet: text,
      };
      evidenceByIndex.set(index, item);
      uniqueSources.push(item);
    }

    if (uniqueSources.length === 0) {
      for (const [i, link] of extractMarkdownLinks(params.content).entries()) {
        const index = i + 1;
        const item: SourceListItem = {
          id: `link-${index}`,
          kind: "web",
          index,
          title: link.title,
          domain: extractDomain(link.url),
          url: link.url,
        };
        if (!seenWebUrls.has(link.url)) {
          seenWebUrls.add(link.url);
          uniqueSources.push(item);
        }
      }
    }
  }

  return { webByIndex, evidenceByIndex, uniqueSources };
}

function escapeMarkdownText(text: string): string {
  return text.replace(/[[\]()]/g, "");
}

function formatCitationToken(
  token: string,
  webByIndex: Map<number, SourceListItem>,
  evidenceByIndex: Map<number, SourceListItem>,
  lastKind: "web" | "evidence" | null,
): { rendered: string; kind: "web" | "evidence" | null } | null {
  const trimmed = token.trim();
  if (!trimmed) return null;

  // Match "Web Source #2" or "Web Sources #2" or trailing "#7" after a Web Source token
  const webMatch = /^(?:Web\s+Sources?\s*#?\s*|#)(\d+)$/i.exec(trimmed);
  if (webMatch && (trimmed.toLowerCase().includes("web") || lastKind === "web")) {
    const idx = Number(webMatch[1]);
    const resolved = webByIndex.get(idx);
    if (resolved?.url) {
      const label = escapeMarkdownText(resolved.domain || `Web #${idx}`);
      const safeUrl = resolved.url.replace(/\(/g, "%28").replace(/\)/g, "%29");
      return {
        rendered: `[${label}](${safeUrl} "cite:web:${idx}")`,
        kind: "web",
      };
    }
    return {
      rendered: `[Web #${idx}](#cite-web-${idx} "cite:web:${idx}")`,
      kind: "web",
    };
  }

  // Match "Evidence #1" or "Evidence #1, Page 4" (note: split handled outside if Page follows)
  const evidenceMatch = /^Evidence\s*#?\s*(\d+)(?:\s+(?:Page|p\.?)\s*(\d+))?$/i.exec(
    trimmed,
  );
  if (evidenceMatch) {
    const idx = Number(evidenceMatch[1]);
    const page = evidenceMatch[2];
    const label = page ? `Evidence #${idx} · p.${page}` : `Evidence #${idx}`;
    return {
      rendered: `[${label}](#cite-evidence-${idx} "cite:doc:${idx}")`,
      kind: "evidence",
    };
  }

  // Attach trailing "Page 4" token if caller passed it separated
  const docMatch = /^Document\s*:\s*(.+?)(?:\s*\((?:Page|p\.?)\s*(\d+)\))?$/i.exec(
    trimmed,
  );
  if (docMatch) {
    const name = escapeMarkdownText(docMatch[1].trim());
    const page = docMatch[2];
    const label = page ? `${name} · p.${page}` : name;
    return {
      rendered: `[${label}](#cite-doc "cite:doc:0")`,
      kind: "evidence",
    };
  }

  if (/^Pasted\s+Text$/i.test(trimmed)) {
    return {
      rendered: `[Pasted Text](#cite-doc "cite:doc:0")`,
      kind: "evidence",
    };
  }

  return null;
}

/**
 * Preprocesses bracketed inline citations like `[Web Source #2]`, `[Evidence #1]`,
 * and `[Evidence #1, Web Source #2]` outside code blocks into Markdown citation links
 * that custom `ReactMarkdown` renderers style as icon pills.
 */
export function preprocessCitationsMarkdown(
  markdown: string,
  webByIndex: Map<number, SourceListItem>,
  evidenceByIndex: Map<number, SourceListItem>,
): string {
  if (!markdown) return markdown;

  // Split by fenced code blocks and inline code spans so code samples stay untouched.
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);

  return segments
    .map((segment, segIdx) => {
      if (segIdx % 2 === 1) return segment;

      return segment.replace(
        /(?<!!)\[([^\]\n]+)\](?![(:])/g,
        (fullMatch, inner: string) => {
          // Merge ", Page X" with the preceding token (e.g. "[Evidence #1, Page 4]" or "[Document: file.pdf, Page 4]")
          const normalized = inner.replace(
            /\s*,\s*(?:Page|p\.?)\s*(\d+)/gi,
            " Page $1",
          );

          // Handle `[Document: file.pdf Page 4]` directly since document names may contain commas.
          if (/^\s*Document\s*:/i.test(normalized) || /^\s*Pasted\s+Text\s*$/i.test(normalized)) {
            const docOnly = normalized.replace(
              /\s+Page\s+(\d+)\s*$/i,
              " (Page $1)",
            );
            const token = formatCitationToken(
              docOnly,
              webByIndex,
              evidenceByIndex,
              null,
            );
            return token ? token.rendered : fullMatch;
          }

          const parts = normalized.split(/\s*[,;]\s*/);
          const renderedParts: string[] = [];
          let lastKind: "web" | "evidence" | null = null;

          for (const part of parts) {
            const formatted = formatCitationToken(
              part,
              webByIndex,
              evidenceByIndex,
              lastKind,
            );
            if (!formatted) {
              return fullMatch;
            }
            renderedParts.push(formatted.rendered);
            lastKind = formatted.kind;
          }

          return renderedParts.length > 0 ? renderedParts.join(" ") : fullMatch;
        },
      );
    })
    .join("");
}
