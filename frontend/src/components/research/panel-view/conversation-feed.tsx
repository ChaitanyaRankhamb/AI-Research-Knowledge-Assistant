"use client";

import * as React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import "highlight.js/styles/github-dark.css";
import {
  Copy,
  Check,
  FileText,
  Loader2,
  Atom,
  Globe,
  ExternalLink,
  Terminal,
  BookOpen,
} from "lucide-react";
import { Button } from "@/src/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/src/components/ui/sheet";
import { ResearchPlanCard } from "./research-plan-card";
import {
  buildMessageSources,
  getFaviconUrl,
  preprocessCitationsMarkdown,
  type SourceListItem,
} from "./citation-utils";
import type { AttachedDocument } from "../research-query-bar";
import type {
  ResearchPlanStep,
  WebSearchResult,
} from "@/components/api/research-query.api";
import type { ResearchSessionMessage } from "@/components/api/research-sessions.api";

export interface ResearchMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  executionId?: string | null;
  attachedDocs?: AttachedDocument[];
  researchPlan?: ResearchPlanStep[];
  planApprovalStatus?: "awaiting_approval" | "edit_requested" | "approved";
  planIterationCount?: number;
  searchResults?: WebSearchResult[];
  retrievedChunks?: string[];
  sources?: ResearchSessionMessage["sources"];
  createdAt: string;
}

interface ConversationFeedProps {
  messages: ResearchMessage[];
  isLoading?: boolean;
  onApprovePlan?: (messageId: string, plan: ResearchPlanStep[]) => void;
  onEditPlan?: (messageId: string, plan: ResearchPlanStep[], feedback: string) => void;
  onSelectCitation?: (chunkIndex: number) => void;
}

/**
 * Helper to recursively extract plain text from React nodes for copying
 */
function extractText(node: React.ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (!node) return "";
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return extractText(props.children);
  }
  return "";
}

/**
 * Dedicated Code Block Component with language tag, syntax highlighting & 1-click copy button
 */
function CodeBlockView({
  language,
  className,
  children,
}: {
  language: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [copied, setCopied] = React.useState(false);

  const handleCopyCode = async () => {
    try {
      const codeText = extractText(children).replace(/\n$/, "");
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy code snippet:", err);
    }
  };

  return (
    <div className="my-3.5 rounded-xl border border-code-border bg-code text-code-foreground overflow-hidden shadow-xs">
      {/* Code Header Bar */}
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-code-header border-b border-code-border text-xs text-code-header-foreground">
        <div className="flex items-center gap-1.5 font-mono text-[11px] lowercase">
          <Terminal className="size-3 text-code-header-foreground" />
          <span>{language || "code"}</span>
        </div>
        <button
          type="button"
          onClick={handleCopyCode}
          className="flex items-center gap-1 px-2 py-0.5 rounded-md hover:bg-code-border text-[11px] text-code-foreground transition-colors"
          title="Copy code"
        >
          {copied ? (
            <>
              <Check className="size-3 text-success" />
              <span className="text-success font-medium">Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {/* Code Body with rehype-highlight styling */}
      <div className="p-3.5 overflow-x-auto text-[13px] font-mono leading-relaxed text-code-foreground">
        <pre className="!=bg-transparent! p-0! m-0! font-mono">
          <code className={className || `hljs ${language ? `language-${language}` : ""}`}>
            {children}
          </code>
        </pre>
      </div>
    </div>
  );
}

/**
 * Renders a small site favicon with graceful fallback to a globe icon.
 */
function SourceFavicon({
  url,
  className = "size-3.5",
}: {
  url?: string;
  className?: string;
}) {
  const [failed, setFailed] = React.useState(false);
  const faviconUrl = url ? getFaviconUrl(url) : null;

  if (!faviconUrl || failed) {
    return <Globe className={`${className} shrink-0 text-primary`} />;
  }

  return (
    // External favicon hostnames vary per web search result and cannot be statically listed in next.config images.remotePatterns.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={faviconUrl}
      alt=""
      width={14}
      height={14}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${className} shrink-0 rounded-full object-cover bg-background`}
    />
  );
}

/**
 * Right-hand drawer displaying all verified web and document sources for a response.
 */
function SourcesSheet({
  open,
  onOpenChange,
  sources,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sources: SourceListItem[];
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-md flex flex-col gap-0 p-0"
      >
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            <BookOpen className="size-4 text-primary" />
            <span>Sources ({sources.length})</span>
          </SheetTitle>
          <SheetDescription>
            Web pages and retrieved document passages referenced in this answer.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {sources.map((src, idx) => {
            const cardBody = (
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted/40">
                  {src.kind === "web" ? (
                    <SourceFavicon url={src.url} className="size-4" />
                  ) : (
                    <FileText className="size-3.5 text-primary" />
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-muted-foreground truncate">
                      {src.kind === "web"
                        ? src.domain || `Source #${idx + 1}`
                        : `Document Evidence${src.index ? ` #${src.index}` : ""}`}
                    </span>
                    {src.url && (
                      <ExternalLink className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary transition-colors" />
                    )}
                  </div>

                  <p className="text-xs font-semibold text-foreground leading-snug line-clamp-2 group-hover:text-primary transition-colors">
                    {src.title}
                  </p>

                  {src.snippet && (
                    <p className="text-[11px] text-muted-foreground leading-relaxed line-clamp-3">
                      {src.snippet}
                    </p>
                  )}
                </div>
              </div>
            );

            return src.url ? (
              <a
                key={`${src.id}-${idx}`}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="group block rounded-xl border border-border/70 bg-card/60 hover:bg-muted/50 hover:border-primary/30 p-3 transition-colors"
              >
                {cardBody}
              </a>
            ) : (
              <div
                key={`${src.id}-${idx}`}
                className="rounded-xl border border-border/70 bg-card/60 p-3"
              >
                {cardBody}
              </div>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function ConversationFeed({
  messages,
  isLoading = false,
  onApprovePlan,
  onEditPlan,
  onSelectCitation,
}: ConversationFeedProps) {
  const feedEndRef = React.useRef<HTMLDivElement | null>(null);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [activeSources, setActiveSources] = React.useState<
    SourceListItem[] | null
  >(null);

  React.useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch (err) {
      console.error("Failed to copy message:", err);
    }
  };

  return (
    <div className="space-y-6 px-4 py-6 pb-44">
      {messages.map((message) => {
        const isUser = message.role === "user";
        const isCopied = copiedId === message.id;
        const { webByIndex, evidenceByIndex, uniqueSources } = !isUser
          ? buildMessageSources(message)
          : {
              webByIndex: new Map<number, SourceListItem>(),
              evidenceByIndex: new Map<number, SourceListItem>(),
              uniqueSources: [] as SourceListItem[],
            };
        const renderedContent = !isUser
          ? preprocessCitationsMarkdown(
              message.content,
              webByIndex,
              evidenceByIndex,
            )
          : message.content;

        return (
          <div
            key={message.id}
            className={`flex items-start gap-3 max-w-4xl mx-auto ${
              isUser ? "justify-end" : "justify-start"
            }`}
          >
            <div
              className={`flex flex-col ${
                isUser ? "max-w-[75%] sm:max-w-[65%] items-end" : "w-full items-start"
              }`}
            >
              {/* User message layout */}
              {isUser ? (
                <div className="flex flex-col items-end gap-2">
                  {/* Attached Documents Chips */}
                  {message.attachedDocs && message.attachedDocs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 justify-end">
                      {message.attachedDocs.map((doc) => (
                        <div
                          key={doc.id}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-muted text-foreground text-xs font-medium border border-border"
                        >
                          <FileText className="size-3 shrink-0" />
                          <span className="truncate max-w-35">
                            {doc.name}
                          </span>
                          <span className="text-[10px] text-muted-foreground font-mono">
                            ({doc.size})
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* User query bubble */}
                  <div className="rounded-2xl px-4 py-2.5 bg-primary text-primary-foreground text-sm shadow-xs leading-relaxed whitespace-pre-wrap">
                    {message.content}
                  </div>
                </div>
              ) : (
                /* Assistant response layout (ChatGPT & Microsoft Copilot style) */
                <div className="w-full flex flex-col gap-2">
                  {/* Research Plan Card (with HITL Approval / Edit controls) */}
                  {message.researchPlan && message.researchPlan.length > 0 && (
                    <ResearchPlanCard
                      steps={message.researchPlan}
                      planApprovalStatus={message.planApprovalStatus}
                      planIterationCount={message.planIterationCount}
                      isActionLoading={isLoading}
                      onApprovePlan={() =>
                        onApprovePlan?.(message.id, message.researchPlan || [])
                      }
                      onEditPlan={(feedback) =>
                        onEditPlan?.(
                          message.id,
                          message.researchPlan || [],
                          feedback,
                        )
                      }
                    />
                  )}

                  {/* Structured Markdown Answer (ChatGPT & Microsoft Copilot rendering) */}
                  {message.content && (
                    <div className="rounded-2xl px-1 py-1 text-sm text-foreground leading-relaxed">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[rehypeHighlight]}
                        components={{
                          h1: ({ ...props }) => (
                            <h1
                              className="text-xl font-bold tracking-tight text-foreground mt-6 mb-3"
                              {...props}
                            />
                          ),
                          h2: ({ ...props }) => (
                            <h2
                              className="text-lg font-bold tracking-tight text-foreground mt-5 mb-2.5 pb-1 border-b border-border/40"
                              {...props}
                            />
                          ),
                          h3: ({ ...props }) => (
                            <h3
                              className="text-base font-semibold text-foreground mt-4 mb-2"
                              {...props}
                            />
                          ),
                          p: ({ ...props }) => (
                            <p
                              className="leading-relaxed mb-3 text-sm text-foreground/90"
                              {...props}
                            />
                          ),
                          ul: ({ ...props }) => (
                            <ul
                              className="list-disc pl-5 mb-3 space-y-1.5 text-sm text-foreground/90"
                              {...props}
                            />
                          ),
                          ol: ({ ...props }) => (
                            <ol
                              className="list-decimal pl-5 mb-3 space-y-1.5 text-sm text-foreground/90"
                              {...props}
                            />
                          ),
                          li: ({ ...props }) => (
                            <li className="leading-relaxed" {...props} />
                          ),
                          blockquote: ({ ...props }) => (
                            <blockquote
                              className="border-l-4 border-primary/80 bg-muted/50 px-3.5 py-2.5 my-3.5 rounded-r-xl text-sm text-foreground/90"
                              {...props}
                            />
                          ),
                          table: ({ ...props }) => (
                            <div className="my-4 overflow-x-auto rounded-xl border border-border shadow-xs">
                              <table
                                className="w-full text-xs text-left border-collapse"
                                {...props}
                              />
                            </div>
                          ),
                          thead: ({ ...props }) => (
                            <thead className="bg-muted/60" {...props} />
                          ),
                          th: ({ ...props }) => (
                            <th
                              className="px-3.5 py-2.5 font-semibold text-foreground border-b border-border"
                              {...props}
                            />
                          ),
                          td: ({ ...props }) => (
                            <td
                              className="px-3.5 py-2 border-b border-border/40 text-foreground/85"
                              {...props}
                            />
                          ),
                          a: ({ href, title, children, ...props }) => {
                            const isCitation =
                              typeof title === "string" &&
                              title.startsWith("cite:");
                            const isInternalCite =
                              typeof href === "string" &&
                              href.startsWith("#cite-");
                            const isDocCite =
                              (typeof title === "string" &&
                                title.startsWith("cite:doc:")) ||
                              (typeof href === "string" &&
                                (href.startsWith("#cite-evidence-") ||
                                  href === "#cite-doc"));

                            if (isInternalCite) {
                              const evidenceMatch =
                                /^#cite-evidence-(\d+)$/.exec(href || "");
                              return (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (evidenceMatch && onSelectCitation) {
                                      onSelectCitation(
                                        Math.max(
                                          0,
                                          Number(evidenceMatch[1]) - 1,
                                        ),
                                      );
                                    }
                                    if (uniqueSources.length > 0) {
                                      setActiveSources(uniqueSources);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 mx-0.5 px-2 py-0.5 rounded-full bg-muted/80 hover:bg-muted border border-border/70 text-[11px] font-medium text-foreground/90 align-baseline cursor-pointer transition-colors"
                                  title="View cited source"
                                >
                                  {isDocCite ? (
                                    <FileText className="size-3 shrink-0 text-primary" />
                                  ) : (
                                    <Globe className="size-3 shrink-0 text-primary" />
                                  )}
                                  <span>{children}</span>
                                </button>
                              );
                            }

                            if (isCitation) {
                              return (
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 mx-0.5 px-2 py-0.5 rounded-full bg-muted/80 hover:bg-muted border border-border/70 text-[11px] font-medium text-foreground/90 align-baseline no-underline transition-colors"
                                  {...props}
                                >
                                  <SourceFavicon url={href} className="size-3" />
                                  <span>{children}</span>
                                </a>
                              );
                            }

                            return (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-primary hover:underline font-medium text-xs align-baseline"
                                {...props}
                              >
                                <SourceFavicon url={href} className="size-3" />
                                <span>{children}</span>
                                <ExternalLink className="size-2.5 inline shrink-0" />
                              </a>
                            );
                          },
                          pre: ({ children }) => <>{children}</>,
                          code({ className, children, ...props }) {
                            const match = /language-(\w+)/.exec(className || "");
                            const isInline = !className && !match && typeof children === "string" && !children.includes("\n");

                            if (isInline) {
                              return (
                                <code
                                  className="px-1.5 py-0.5 rounded-md font-mono text-[12px] bg-muted/80 text-foreground border border-border/50"
                                  {...props}
                                >
                                  {children}
                                </code>
                              );
                            }

                            const lang = match ? match[1] : "";

                            return (
                              <CodeBlockView
                                language={lang}
                                className={className}
                              >
                                {children}
                              </CodeBlockView>
                            );
                          },
                        }}
                      >
                        {renderedContent}
                      </ReactMarkdown>
                    </div>
                  )}

                  {/* Response Actions Toolbar */}
                  <div className="flex items-center justify-between gap-2 pt-1.5 px-1">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => handleCopy(message.id, message.content)}
                      className="text-muted-foreground hover:text-foreground cursor-pointer"
                      title="Copy response"
                    >
                      {isCopied ? (
                        <Check className="size-3.5 text-success" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </Button>

                    {uniqueSources.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setActiveSources(uniqueSources)}
                        className="h-7 px-2.5 rounded-full border-border/70 bg-background/80 hover:bg-muted/70 text-xs font-medium text-foreground/90 gap-2 cursor-pointer"
                        title="View all cited sources"
                      >
                        <span className="flex items-center -space-x-1.5">
                          {uniqueSources.slice(0, 3).map((src, idx) => (
                            <span
                              key={`${src.id}-${idx}`}
                              className="flex size-4 items-center justify-center rounded-full border border-background bg-muted overflow-hidden"
                            >
                              {src.kind === "web" ? (
                                <SourceFavicon
                                  url={src.url}
                                  className="size-3.5"
                                />
                              ) : (
                                <FileText className="size-2.5 text-primary" />
                              )}
                            </span>
                          ))}
                        </span>
                        <span>Sources</span>
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}

      {/* Loading & Synthesizing Indicator */}
      {isLoading && (
        <div className="flex items-start gap-3 max-w-4xl mx-auto">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20 shadow-xs mt-0.5 animate-pulse">
            <Atom className="size-4.5 animate-spin" />
          </div>

          <div className="flex flex-col gap-2 w-full max-w-lg">
            <div className="flex items-center gap-2 text-xs font-medium text-primary">
              <Loader2 className="size-3.5 animate-spin" />
              <span>
                Searching knowledge sources and executing research tasks...
              </span>
            </div>

            <div className="rounded-2xl p-4 bg-card/60 border border-border/60 space-y-2.5">
              <div className="h-3.5 bg-muted/80 rounded-md animate-pulse w-3/4" />
              <div className="h-3.5 bg-muted/80 rounded-md animate-pulse w-full" />
              <div className="h-3.5 bg-muted/80 rounded-md animate-pulse w-5/6" />
            </div>
          </div>
        </div>
      )}

      <div ref={feedEndRef} />

      <SourcesSheet
        open={activeSources !== null}
        onOpenChange={(open) => {
          if (!open) setActiveSources(null);
        }}
        sources={activeSources || []}
      />
    </div>
  );
}
