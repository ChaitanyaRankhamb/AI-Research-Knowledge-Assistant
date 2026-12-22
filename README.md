# AI Research & Knowledge Assistant

A distributed, fault-tolerant, human-in-the-loop AI research platform built with **Next.js 16**, **Express 5**, **LangGraph**, **Google Gemini**, **Tavily**, **MongoDB Replica Set (Transactions & Change Streams)**, **Redis / BullMQ**, **MinIO**, **Qdrant**, and **Nginx**.

Rather than sending a single synchronous prompt to an LLM, **AI Research & Knowledge Assistant** decomposes questions into dependency-aware research plans, pauses for user review and replanning, routes documents intelligently between direct-context and crash-resilient RAG ingestion, executes independent tasks in parallel waves with live web search, streams real-time progress over Server-Sent Events (SSE) across horizontally scaled API replicas, and guarantees durable state transitions through the **Transactional Outbox Pattern**, **idempotency keys**, and **MongoDB lease-based execution recovery**.

> **Supplementary Engineering Docs**
> - [Architecture, HLD, LLD & Ports/Adapters Matrix](docs/architecture.md)
> - [Complete API & SSE Reference](docs/api-reference.md)
> - [Operations, Deployment & Environment Variables](docs/operations-and-env.md)

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Features and Functional Capabilities](#2-features-and-functional-capabilities)
3. [System Architecture](#3-system-architecture)
   - [Architecture Overview](#31-architecture-overview)
   - [Distributed System Design](#32-distributed-system-design)
   - [Event-Driven Architecture & Transactional Outbox](#33-event-driven-architecture--transactional-outbox)
   - [High-Level & Low-Level Design](#34-high-level--low-level-design)
4. [AI Research Workflow – LangGraph](#4-ai-research-workflow--langgraph)
5. [Document Ingestion and RAG Architecture](#5-document-ingestion-and-rag-architecture)
6. [Database Design](#6-database-design)
7. [Reliability and Fault Tolerance](#7-reliability-and-fault-tolerance)
8. [Real-Time Communication (SSE & Redis Pub/Sub)](#8-real-time-communication-sse--redis-pubsub)
9. [Technology Stack](#9-technology-stack)
10. [API Overview](#10-api-overview)
11. [User Interface & Screenshot Locations](#11-user-interface--screenshot-locations)
12. [Installation and Setup](#12-installation-and-setup)
13. [Security](#13-security)
14. [Performance and Observability](#14-performance-and-observability)
15. [Architecture Decisions and Trade-offs](#15-architecture-decisions-and-trade-offs)
16. [Testing](#16-testing)
17. [Deployment and Infrastructure](#17-deployment-and-infrastructure)
18. [Limitations and Future Improvements](#18-limitations-and-future-improvements)
19. [Unverified Details & Repository Gaps](#19-unverified-details--repository-gaps)

---

## 1. Project Overview

### Problem Statement

Researching complex technical, academic, or business topics requires breaking down broad questions, cross-referencing external sources with large private documents, synthesizing trade-offs, and preserving verifiable citations.

### Why Traditional Approaches and Ordinary AI Chatbots Fall Short

| Approach | Common Limitations |
|---|---|
| **Traditional manual research** | Slow, fragmented across browser tabs and PDFs, difficult to track evolving plans or audit sources. |
| **Ordinary single-prompt AI chatbots** | Execute synchronously inside HTTP timeouts; give users no control over the research strategy; blindly stuff or truncate large files; provide weak citation grounding; lose progress on crashes, refreshes, or API rate limits; cannot scale background work independently of web traffic. |

### How AI Research & Knowledge Assistant Addresses These Problems

- **Plan before executing (HITL)**: Generates a structured 3–6 task DAG plan and waits for explicit user approval or feedback-driven replanning before spending tokens on web searches and synthesis.
- **Size-aware document routing (Conditions 1–6d)**: Injects small inputs (`< 0.5 MB`) directly into prompt context to avoid unnecessary RAG overhead, while routing large inputs (`>= 0.5 MB`) through a 4-node crash-resilient chunking, embedding, and Qdrant retrieval pipeline.
- **Wave-based concurrent execution**: Runs independent tasks in parallel (with Tavily web search) and passes their findings to dependent synthesis tasks.
- **Decoupled, resilient backend**: Separates stateless HTTP API replicas (`app.js`), an outbox event relay (`relay.js`), and BullMQ workers (`worker.js`), using MongoDB ACID transactions, Change Streams, atomic leases, heartbeats, and Redis Pub/Sub SSE fan-out.
- **Evidence-grounded answers**: Stores structured web and document citations on messages and renders them inline with a slide-over Sources panel.

### Project Objectives & Target Users

- **Objectives**: Provide a reliable, auditable, horizontally scalable research workspace demonstrating production-grade distributed systems and AI engineering patterns (Hexagonal Ports & Adapters, Transactional Outbox, Idempotency, Cooperative Cancellation, Crash Recovery).
- **Target users**: Engineers, researchers, analysts, and students who synthesize information from both live web sources and multi-page documents (`.pdf`, `.docx`, `.doc`, `.txt`, `.csv`, `.json`, `.md`).

### Key Differentiating Capabilities

1. **Human-in-the-loop versioned planning** (`ResearchPlanVersion` with `superseded` / `approved` audit trail).
2. **Crash-resilient chunk-level RAG ingestion** (`ChunkStorage` tracks `embeddingStatus` and `storageStatus` with per-chunk leases).
3. **Dual-channel real-time SSE** (durable outbox lifecycle events + ephemeral LangGraph progress ticks fanned out via Redis Pub/Sub).
4. **Cooperative cross-process stop & resume** (MongoDB state + Redis stop key + Pub/Sub + `AsyncLocalStorage` `AbortSignal`).
5. **Provider-agnostic Hexagonal Architecture** (26 port/adapter boundaries across DB, LLM, embeddings, vector store, search, storage, queues, Pub/Sub, tokens, and email).

---

## 2. Features and Functional Capabilities

### Implemented Features

| Feature | What It Does & Why It Is Needed | User Interaction | Internal Mechanism & Backend Components |
|---|---|---|---|
| **Authentication & OAuth** | Email-based registration with 6-digit OTP verification (Novu), passwordless email login, Google OAuth 2.0, JWT cookies + refresh rotation. | `/register`, `/verify`, `/login`, Account menu logout. | `user`, `verify`, `checkUsername` modules, `JwtTokenSignerAdapter`, `RedisTokenStoreAdapter`, `NovuNotificationAdapter`, `passport.config.ts`. |
| **Research Planning (HITL)** | Decomposes any query/document into 3–6 dependency-aware tasks (`dependsOn`) before execution, preventing wasted compute on misaligned goals. | Submit query → review `ResearchPlanCard` → click **Approve & Execute**. | `plannerNode` (`GeneratedResearchPlanSchema` via Gemini structured output), `ResearchQueryPlanService.persistPlanVersion`, `ResearchPlanVersionModel`. |
| **Iterative Replanning** | Rebuilds the plan based on user feedback while preserving document context and retrieved vector chunks from the initial planning pass. | Click **Edit Plan** → submit feedback → review updated plan version. | `replanNode`, `action: "edit_plan"`, `extractPersistedIngestionState`, supersedes previous pending plan version, emits `replanGenerated`. |
| **Adaptive Document Intelligence (Conditions 1–6d)** | Automatically chooses `none`, `direct` (`< 0.5 MB`), or `ingest` (`>= 0.5 MB`) mode across query, uploaded file, pasted text, and combinations. | Attach document via paperclip button in `ResearchQueryBar` (or send `pastedText` via API). | `conditions/condition-1..6d*.ts`, `DocumentLoader` (`pdf-parse`, `mammoth`, UTF-8), `FileService` + `MinioObjectStorageAdapter`. |
| **Crash-Resilient RAG Ingestion** | Chunks, embeds, and indexes large files/pasted text into MongoDB and Qdrant with per-chunk leases so retries resume without duplicating work. | Automatic when uploaded file or pasted text `>= 0.5 MB`; progress streamed live. | `IngestionGraphWorkflow` (`extractDocument → splitIntoChunks → processEmbeddings → storeInQdrant`), `ChunkStorageModelRepo`, `GeminiEmbeddingAdapter`, `QdrantVectorStoreAdapter`. |
| **Live Web Research** | Grounds independent research tasks with fresh web sources while skipping redundant searches on synthesis steps. | Automatic during approved plan execution. | `executeConcurrentResearchStepsNode` invokes `TavilySearchAdapter` (`maxResults: 3`) only when `dependsOn.length === 0`. |
| **Parallel DAG Task Execution** | Executes independent tasks concurrently in waves; injects prerequisite findings into dependent tasks. | Automatic after **Approve & Execute**. | `executeTasksWithConcurrency` wave loop in `execute-research-step.node.ts`, `sanitizePlanTasks`, per-step MongoDB leases & heartbeats. |
| **Evidence-Grounded Answer Synthesis** | Produces structured Markdown reports with inline web/document citations, GFM tables, highlighted code blocks, and a Sources drawer. | Read answer, click inline citation pills or **Sources** button, copy text/code. | `generateAnswerNode`, `buildPromptForState` (3 prompt templates), `buildMessageSources`, `conversation-feed.tsx`, `citation-utils.ts`. |
| **Real-Time Progress & Lifecycle SSE** | Replaces HTTP polling with instant progress labels, plan-ready notifications, completion updates, and session-title updates. | Transparent in UI; zero polling loops. | `SseHubService`, `RedisPubSubPublisherAdapter`, `RedisPubSubSubscriberAdapter`, `RedisProgressNotifierAdapter`, `useResearchEvents`. |
| **Cooperative Stop & Resume** | Cancels active LLM/Tavily/DAG work mid-flight across API and worker containers and resumes later from completed steps. | Click stop square button in query bar → click **Resume**. | `POST /api/research-executions/:id/stop` & `/resume`, `RedisExecutionStopSignalAdapter`, `ExecutionAbortRegistry`, `AsyncLocalStorage`. |
| **Failed Execution Retry** | Allows users and idempotent replays to safely retry failed jobs without re-running completed nodes/steps. | Click **Retry** on `ResearchErrorBanner`. | `POST /api/research-executions/:id/retry`, `prepareRetry` CAS, `researchRequested` outbox event. |
| **Async AI Session Naming** | Generates concise 4–8 word titles (max 80 chars) for new research chats in the background. | Automatic on first query; sidebar spinner updates to title via SSE. | `researchSessionCreated` outbox event → `session-naming` queue → `session-naming.worker.ts` → `ResearchSessionNameService`. |
| **Session History Management** | Lists, searches, loads full chronological conversations/plans, renames (`customTitle`), and cascade-deletes sessions. | Sidebar list, search bar, `...` menu Rename/Delete. | `research-session` module (`/api/research-sessions/*`), `useResearchSessions`. |
| **Multi-Model Gemini Failover** | Routes stages (`planning`, `step_execution`, `final_answer`, `session_naming`) to task-appropriate models and fails over immediately on 429/5xx/timeouts. | Automatic backend resilience. | `GeminiLlmAdapter` (`maxRetries: 0` per model, ordered fallback chain, thinking-config fallback). |

### Partially Implemented Features

| Feature | Current State | Gap |
|---|---|---|
| **Multi-file UI attachment** | `ResearchQueryBar` `<input type="file" multiple>` lets users attach multiple files as chips. | `useResearchConversation` only submits `docs[0]?.file`, and backend `documentUpload` enforces `files: 1` (`upload.single("document")`). |
| **Pasted text input** | Fully supported end-to-end by backend API (`pastedText` JSON/multipart field, Conditions 3, 5, 6a–6d). | No dedicated pasted-text field exists in the frontend UI (`ResearchQueryBar` sends `query` and `document` only). |
| **Plan step progress display** | Backend tracks per-step status (`pending`/`processing`/`completed`/`failed`/`skipped`/`stopped`) and exposes it via `GET /api/research-executions/:id`. | `ResearchPlanCard` currently has its status badge commented out and `mapSessionHistory` initializes loaded steps as `status: "pending"` without fetching step-level results. |
| **Access token blacklisting** | `authMiddleware` and `RedisTokenStoreAdapter` check `blacklist:<accessToken>`. | `logoutService` deletes `refresh:<userId>` (which blocks reuse immediately) but never writes revoked access tokens into `blacklist:<accessToken>`. |
| **Session delete cleanup** | Deletes messages, plans, executions, idempotency records, unpublished outbox events, session doc, and queued naming job. | Does **not** delete MinIO objects, `ChunkStorage` docs, or Qdrant vectors. |

### Planned / Stubbed Features

| Feature | Evidence in Repository |
|---|---|
| **Voice query input** | `ResearchQueryBar` renders a microphone button, but `toggleVoiceRecording()` in `frontend/src/components/research/research-query-bar.tsx` is an empty stub. Nginx comment notes "25MB audio" support, but no audio upload/transcription route exists in backend. |
| **Password-based credentials auth** | `bcryptjs` appears in `backend/package.json` dependencies, but is unused across `backend/src/`; login is currently email-only. |
| **Alternate LLM / Search / Vector adapters** | `api-error-handler.ts` and port comments reference OpenAI, Anthropic, Brave, and Pinecone as swappable future adapters, but only Gemini, Tavily, Qdrant, and MinIO are implemented. |
| **Inline document citation viewer / chunk highlighting** | `ConversationFeed` accepts an optional `onSelectCitation(chunkIndex)` prop, but `ResearchConversationView` does not wire it — clicking doc pills opens the `SourcesSheet` summary drawer instead. |

---

## 3. System Architecture

### 3.1 Architecture Overview

```mermaid
flowchart LR
    User(["Browser Client"])
    Next["Next.js 16 Frontend<br/>(frontend:3000)"]
    Nginx["Nginx 1.31.6<br/>TLS :443, Rate Limit<br/>least_conn"]

    subgraph APIReplicas["Stateless API Tier (dist/app.js)"]
        B1["backend1:8000"]
        B2["backend2:8000"]
        B3["backend3:8000"]
    end

    Relay["Outbox Relay<br/>(dist/relay.js)"]
    Worker["Queue Worker<br/>(dist/worker.js)<br/>concurrency: 5 / queue"]

    subgraph Data["Shared Persistence & Messaging"]
        Mongo[("MongoDB 7.0<br/>Replica Set rs0<br/>mongo1/2/3")]
        Redis[("Redis Stack<br/>BullMQ · Tokens · Pub/Sub")]
        MinIO[("MinIO<br/>S3 Object Storage")]
        Qdrant[("Qdrant<br/>Vector DB")]
    end

    subgraph External["External Services"]
        Gemini["Google Gemini<br/>LLM & Embeddings"]
        Tavily["Tavily Search"]
        Novu["Novu Email OTP"]
        GoogleOAuth["Google OAuth 2.0"]
    end

    User -->|HTTPS / SSE| Nginx
    Nginx -->|/| Next
    Nginx -->|/api /auth /verify /check-username| B1 & B2 & B3
    Nginx -->|/api/events/stream<br/>unbuffered| B1 & B2 & B3

    APIReplicas --> Mongo
    APIReplicas --> Redis
    APIReplicas --> MinIO
    APIReplicas --> Novu
    APIReplicas --> GoogleOAuth

    Mongo -->|Change Stream + Poll| Relay
    Relay -->|Enqueue Jobs| Redis
    Relay -->|Publish Lifecycle Events| Redis

    Redis -->|Consume Jobs| Worker
    Worker --> Mongo
    Worker --> MinIO
    Worker --> Qdrant
    Worker --> Gemini
    Worker --> Tavily
    Worker -->|Progress + Stop Sub| Redis
```

### 3.2 Distributed System Design

- **Stateless backend instances**: `backend1`, `backend2`, and `backend3` store zero session state in local memory. JWT verification checks Redis (`refresh:<userId>`, `blacklist:<accessToken>`), uploaded documents go directly to MinIO, and research state lives in MongoDB.
- **Load balancing**: Nginx routes API and SSE traffic using `least_conn` with passive failover (`max_fails=3 fail_timeout=10s`). Any replica can accept `POST /api/research-query`, approve a plan, stop an execution, or host a user's SSE socket.
- **Shared infrastructure**: All API replicas, the relay, and the worker share the 3-node MongoDB `rs0` replica set (`mongo1` priority 2, `mongo2`/`mongo3` priority 1), Redis Stack (AOF persistence enabled via `--appendonly yes`), MinIO, and Qdrant.
- **Distributed job processing & independent worker scaling**: Heavy AI/document work is decoupled via BullMQ queues (`research-workflow`, `session-naming`). Workers scale horizontally by running additional `dist/worker.js` replicas — atomic MongoDB event/step/chunk leases prevent concurrent workers from executing the same unit of work.
- **Concurrent execution**: Inside each worker process, both BullMQ queues run with `concurrency: 5`. Inside each research execution, `executeConcurrentResearchStepsNode` executes all dependency-ready tasks in parallel waves.
- **Cross-instance request handling**: A user can submit a query to `backend1`, maintain their SSE stream on `backend3`, and click **Stop** hitting `backend2`. MongoDB guarantees state consistency, the outbox relay propagates lifecycle events via Redis Pub/Sub to `backend3`, and `backend2` publishes the stop signal to `worker`.

### 3.3 Event-Driven Architecture & Transactional Outbox

The system uses the **Transactional Outbox Pattern** to eliminate the dual-write problem between MongoDB and Redis/BullMQ. Domain mutations and their corresponding `OutboxEvents` documents commit inside the same MongoDB replica-set transaction (`w: "majority", j: true`).

- **Event Producers**:
  - `ResearchQueryService`: `researchRequested`, `researchSessionCreated`
  - `ResearchQueryPlanService`: `planGenerated`, `replanGenerated`, `planApproved`
  - `ResearchQueryResultService`: `researchCompleted`
  - `ResearchExecutionService`: `researchRequested` (retry/resume), `researchStopped`
  - `ResearchSessionNameService`: `sessionNamingRequested`, `sessionNamed`
  - `research-workflow.worker.ts`: `researchFailed` (terminal failures only)
  - `session-naming.worker.ts`: `sessionNamingFailed` (terminal failures only)
- **Relay & Dispatcher**: `OutboxRelayService` listens to MongoDB Change Streams (`operationType: "insert"`) for low latency and runs a `2000 ms` fallback polling sweep for missed events or expired `60 s` leases. `OutboxEventDispatcher` maps command events to BullMQ queues and the 8 durable lifecycle events to Redis Pub/Sub.
- **Failure & Retry Handling**: Invalid payloads throw `NonRetryableOutboxEventError` (terminal `"failed"`). Transient dispatch errors (e.g., Redis temporarily unavailable) reschedule `nextAttemptAt` with exponential backoff (`2s` base, `60s` cap, `10` max attempts). Published records are purged after 7 days via a MongoDB TTL index on `publishedAt`.

```mermaid
sequenceDiagram
    participant Client as Frontend (Browser)
    participant API as Express API Replica
    participant Mongo as MongoDB rs0
    participant Relay as Outbox Relay
    participant Redis as Redis (BullMQ & Pub/Sub)
    participant Worker as BullMQ Worker

    Client->>API: POST /api/research-query (Idempotency-Key)
    API->>Mongo: Begin Transaction
    API->>Mongo: Insert Session, Message, Execution, IdempotencyRecord
    API->>Mongo: Insert OutboxEvent (researchRequested + researchSessionCreated)
    API->>Mongo: Commit Transaction (majority, journaled)
    API-->>Client: 202 Accepted { sessionId, executionId, requestId }

    Mongo-->>Relay: Change Stream Insert (fallback: 2s poll)
    Relay->>Mongo: Atomic Claim (status=processing, lease=60s)
    Relay->>Redis: Enqueue BullMQ job (research-workflow)
    Relay->>Mongo: Mark OutboxEvent published

    Redis-->>Worker: Dequeue research-workflow job
    Worker->>Redis: Publish ephemeral progress ticks (user-events:userId)
    Redis-->>API: Fan-out to API replica holding SSE socket
    API-->>Client: SSE progress events

    Worker->>Mongo: Transaction: Save PlanVersion + OutboxEvent (planGenerated)
    Mongo-->>Relay: Change Stream Insert
    Relay->>Mongo: Atomic Claim
    Relay->>Redis: Publish planGenerated (user-events:userId)
    Relay->>Mongo: Mark OutboxEvent published
    Redis-->>API: Deliver planGenerated
    API-->>Client: SSE event: planGenerated
```

### 3.4 High-Level & Low-Level Design

See [docs/architecture.md](docs/architecture.md) for:
- Complete HLD component diagram showing all runtime boundaries.
- Full 26-row **Ports & Adapters / Dependency Inversion Matrix**.
- Component-by-component LLD (responsibility, input/output, internal processing, dependencies, data flow, DB interactions, error handling, retry/recovery) for all 14 core modules.
- Complete step-by-step HTTP-to-final-answer execution trace.

---

## 4. AI Research Workflow – LangGraph

`ResearchGraphWorkflow` (`backend/src/modules/research-query/langgraph/research-graph.ts`) compiles a `StateGraph(ResearchState)` orchestrating planning, replanning, optional RAG ingestion/retrieval, parallel DAG step execution, and final synthesis.

> **Important Distinction — No LangGraph Checkpointer**:
> `workflow.compile()` is called **without** a LangGraph checkpointer (`MemorySaver`, `PostgresSaver`, `MongoDBSaver`, etc.). All durability, event replay, lease ownership, and crash recovery are implemented through **custom MongoDB execution persistence** (`ResearchExecutions` and `ChunkStorage` collections) wrapped around each node via `runTrackedNode()`.

### Graph State (`ResearchState`)

| Field Group | Fields |
|---|---|
| **Identifiers** | `query`, `userId`, `sessionId`, `executionId`, `executionWorkerId` |
| **Document / Input** | `document` (`documentId`, `fileName`, `mimeType`, `sizeBytes`, `storagePath?`, `content?`), `rawDocument`, `pastedText`, `pastedTextSizeBytes`, `documentMode` (`"none" \| "direct" \| "ingest"`) |
| **RAG Metadata** | `ingestionStatus` (`"not_required" \| "pending" \| "completed" \| "failed"`), `ingestionStats`, `vectorStoreRef` |
| **HITL Planning** | `planApprovalStatus` (`"awaiting_approval" \| "edit_requested" \| "approved"`), `userPlanEdits`, `planIterationCount` |
| **Execution Data** | `conversationHistory`, `researchPlan` (`ResearchPlanStep[]`), `searchResults` (`SearchResultItem[]`), `retrievedChunks` (`string[]`), `finalAnswer` |

### Actual Compiled Graph Topology

```mermaid
flowchart TD
    START((START)) --> RE{routeEntry}

    RE -->|"awaiting_approval & direct/none<br/>(or ingest w/ chunks)"| PLAN[plannerNode]
    RE -->|"edit_requested & chunks ready<br/>(or direct/none)"| REPLAN[replanNode]
    RE -->|"ingest & ingestion != completed"| ING["ingestionNode<br/>(runs 4-node IngestionGraphWorkflow)"]
    RE -->|"ingest & completed & no chunks"| RET[retrievalNode]
    RE -->|"approved & (direct/none or chunks ready)"| EXEC["executeConcurrentResearchStepsNode<br/>(parallel DAG waves)"]

    ING --> RET
    RET --> RAR{routeAfterRetrieval}
    RAR -->|awaiting_approval| PLAN
    RAR -->|edit_requested| REPLAN
    RAR -->|approved| EXEC

    PLAN --> END1((END: await user approval))
    REPLAN --> END2((END: await user approval))
    EXEC --> ANS[generateAnswerNode]
    ANS --> END3((END: persist final answer))
```

### Node Responsibilities

| Node | Responsibility | Key Implementation Details |
|---|---|---|
| **`plannerNode`** | Generates initial 3–6 task DAG plan. | Structured output via `GeneratedResearchPlanSchema` (`task: "planning"`, `maxOutputTokens: 2048`, `thinkingLevel: "LOW"`). Treats document/retrieved tags as untrusted data. Falls back to `createFallbackPlan()` (4 steps) if LLM fails or returns `< 3` tasks. |
| **`replanNode`** | Revises existing plan using `userPlanEdits`. | Reuses existing document context and `retrievedChunks`. Increments `planIterationCount`, clears `userPlanEdits`. Falls back to resetting existing plan steps to `pending` on LLM failure. |
| **`ingestionNode`** | Delegates large content to `IngestionGraphWorkflow`. | Only runs when `documentMode === "ingest"` and content meets `>= 0.5 MB`. Uses tracked runner when `executionId` exists. Returns updated `document`, `ingestionStatus: "completed"`, and `ingestionStats`. |
| **`retrievalNode`** | Queries Qdrant for top relevant chunks. | `DEFAULT_RETRIEVAL_TOP_K = 8`, filtered by `{ documentId }`. Query falls back to `document.content.slice(0, 500)` or a broad document-overview prompt if no user query was given. Formats chunks as `[Evidence #N, Page X, Source: ...]`. |
| **`executeConcurrentResearchStepsNode`** | Executes tasks in dependency waves. | Restores completed steps from MongoDB (`restoreResearchPlanSteps`). Finds pending steps whose `dependsOn` are complete and runs each wave in parallel via `executeTasksWithConcurrency`. Independent tasks (`dependsOn.length === 0`) call Tavily (`maxResults: 3`); dependent tasks skip web search and synthesize prerequisite findings. Deduplicates `searchResults` by URL. |
| **`generateAnswerNode`** | Synthesizes final Markdown report. | Fails if any step is incomplete. Dispatches prompt via `buildPromptForState` (`none` / `direct` / `ingest`), calls Gemini (`maxOutputTokens: 16384`, `thinkingLevel: "MEDIUM"`), appends turn to `conversationHistory`. |

> **Note on unused legacy nodes**: `prepareResearchStepNode` and `routeAfterResearchStep` are exported in `backend/src/modules/research-query/langgraph/nodes/index.ts`, but are **not wired** into `ResearchGraphWorkflow.buildWorkflow()`. The graph uses wave-based `executeConcurrentResearchStepsNode` instead.

### Adaptive Input Routing Matrix (Conditions 1–6d)

Threshold: `LARGE_DOCUMENT_THRESHOLD_BYTES = 0.5 * 1024 * 1024` (`524,288` bytes; `>=` triggers `ingest` mode).

| Condition | Inputs | `documentMode` | Response `mode` | Behavior |
|---|---|---|---|---|
| **1** | Query only | `none` | `query_only` | Plans & executes using live web search only. |
| **2** | Small doc (`< 0.5 MB`) ± query | `direct` | `direct` | Extracts full text in memory, injects into prompt context. |
| **3** | Small pasted text (`< 0.5 MB`) ± query | `direct` | `direct_pasted_text` | Injects pasted text directly into prompt context. |
| **4** | Large doc (`>= 0.5 MB`) ± query | `ingest` | `ingest` | MinIO → 4-node ingestion → Qdrant Top-8 retrieval. |
| **5** | Large pasted text (`>= 0.5 MB`) ± query | `ingest` | `ingest_pasted_text` | Splits & ingests pasted text directly → Qdrant Top-8 retrieval. |
| **6a** | Small doc + small pasted text | `direct` | `dual_direct_small` | Concatenates both into direct prompt context. |
| **6b** | Large doc + small pasted text | `ingest` | `large_doc_ingest_small_pasted_direct` | Ingests large doc; appends small pasted text to query notes. |
| **6c** | Large doc + large pasted text | `ingest` | `dual_large_ingest` | Ingests both uploaded file and pasted text into Qdrant. |
| **6d** | Small doc + large pasted text | `ingest` | `small_doc_direct_large_pasted_ingest` | Ingests large pasted text; passes small doc text directly via `document.content`. |

### Multi-Model Gemini Routing (`GeminiLlmAdapter`)

| Task | Env Override | Primary Model | Task Fallback | Default / Global Fallbacks | Thinking Level |
|---|---|---|---|---|---|
| `session_naming` | `GOOGLE_GEMINI_SESSION_NAMING_MODEL` | `gemini-4-hydrogen` | — | `GOOGLE_GEMINI_MODEL` (`gemini-3.8-flash`) → `gemini-3.6-flash` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` | `LOW` |
| `planning` | `GOOGLE_GEMINI_PLANNER_MODEL` | `gemini-helium` | `gemini-4-hydrogen` | same | `LOW` |
| `step_execution` | `GOOGLE_GEMINI_STEP_MODEL` | `gemini-4-hydrogen` | — | same | `LOW` |
| `final_answer` | `GOOGLE_GEMINI_FINAL_MODEL` | `gemini-helium` | `gemini-4-hydrogen` | same | `MEDIUM` |

`maxRetries: 0` is passed to LangChain per model so 429/503/timeout/unsupported errors immediately fail over to the next candidate model. If a model rejects `thinkingConfig`, the adapter retries that same model once with `disableThinking: true`.

---

## 5. Document Ingestion and RAG Architecture

Large documents and pasted text (`>= 0.5 MB`) execute inside `IngestionGraphWorkflow`, a 4-node sequential LangGraph sub-graph designed to survive worker crashes at any point without repeating completed work.

```mermaid
flowchart LR
    Upload["POST /api/research-query<br/>(Multer memory, < 10 MB)"] --> Hash["SHA-256 Hash<br/>Per-User Dedup"]
    Hash --> MinIO[("MinIO Object Storage<br/>userId/hash_filename")]

    MinIO -->|"Lazy download if<br/>chunks not yet split"| N1["1. extractDocument<br/>pdf-parse / mammoth / UTF-8"]
    Pasted["Large Pasted Text"] --> N1

    N1 -->|"TextDocument[]<br/>(in memory only)"| N2["2. splitIntoChunks<br/>RecursiveCharacterTextSplitter<br/>4000 chars / 200 overlap"]

    N2 -->|"MongoDB Transaction<br/>slices of 500 + mark step complete"| CS[("MongoDB: ChunkStorage<br/>embeddingStatus=pending<br/>storageStatus=pending")]

    CS -->|"Claim batch (10), lease 2m"| N3["3. processEmbeddings<br/>Gemini gemini-embedding-001<br/>(sub-batch 25, 20s cooldown)"]
    N3 -->|"bulkWrite vectors +<br/>embeddingStatus=completed"| CS

    CS -->|"Claim embedded batch (100)"| N4["4. storeInQdrant<br/>Deterministic UUID-v5 Point IDs<br/>Cosine Distance (3072-dim)"]
    N4 --> Qdrant[("Qdrant Vector DB<br/>wait: true")]
    N4 -->|"storageStatus=completed"| CS

    Query["User Query / Overview"] --> EmbQ["embedQuery()"]
    EmbQ --> Search["retrievalNode<br/>Top-8 Cosine Search<br/>filter: documentId"]
    Qdrant --> Search
    Search --> Prompt["Planner / Replanner /<br/>Steps / Final Answer"]
```

### Why Each Technology Is Used

| Component | Role in Pipeline | Why It Is Used |
|---|---|---|
| **MinIO** | Stores raw uploaded binaries (`userId/${sha256}_${name}`). | Keeps MongoDB lean; enables SHA-256 per-user deduplication and lazy download only when chunking hasn't committed yet. |
| **`pdf-parse` / `mammoth`** | Extracts page-level PDF text and raw DOCX/DOC text in memory. | Preserves page metadata on PDFs for citations (`Page X`); `.txt`/`.md`/`.csv`/`.json` decode as UTF-8. |
| **`RecursiveCharacterTextSplitter`** | Splits content into `4000`-char chunks with `200`-char overlap. | Respects semantic boundaries while keeping overlap continuity for retrieval. |
| **MongoDB `ChunkStorage`** | Staging ledger storing chunk text, metadata, embedding vector, and two independent stage statuses (`embeddingStatus`, `storageStatus`). | Enables crash-resilient resumption: if Qdrant fails, already-generated Gemini embeddings are never billed or computed twice. |
| **Google `gemini-embedding-001`** | Generates `3072`-dim vectors (configurable via `GOOGLE_GEMINI_EMBEDDING_DIMENSIONS`). | Splits oversized batches into sub-batches of `25` with a `20 s` cooldown and `3` retry attempts for free-tier RPM ceilings. |
| **Qdrant** | Cosine similarity search over chunk embeddings with metadata payload filtering (`documentId`). | Dedicated HNSW vector index independent from transactional MongoDB workloads. |

### Deterministic Idempotency Keys Across Retries

- **Document ID**: `buildDeterministicPointId("doc:" + executionId)`
- **Chunk ID**: `${documentId}:${documentVersion}:${chunkIndex}`
- **Qdrant Point ID**: `buildDeterministicPointId(ingestionId + ":" + chunkId)` (SHA-256 formatted as RFC 4122 UUID v5)

---

## 6. Database Design

All relational/transactional data resides in a **3-node MongoDB 7.0 replica set (`rs0`)** configured with `w: "majority"`, `journal: true`, `retryWrites: true`, `retryReads: true`, and `readPreference: "primary"`.

### Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ ResearchSession : owns
    User ||--o{ ResearchMessage : authors
    User ||--o{ IdempotencyRequest : submits
    ResearchSession ||--o{ ResearchMessage : contains
    ResearchSession ||--o{ ResearchPlanVersion : versions
    ResearchSession ||--o{ ResearchExecution : tracks
    ResearchPlanVersion ||--o{ ResearchExecution : linked_to
    ResearchPlanVersion ||--o{ ResearchMessage : referenced_by
    ResearchExecution ||--o{ OutboxEvent : emits_as_aggregate
    ResearchSession ||--o{ OutboxEvent : emits_as_aggregate
    ResearchExecution ||--o{ ChunkStorage : ingests_via_ingestionId
    ResearchExecution ||--o| IdempotencyRequest : deduplicates

    User {
        ObjectId _id PK
        string email UK
        string username
        string avatar
        boolean emailVerified
        number verificationCode
        date verificationExpiry
        boolean isActive
        array providers "google | credentials"
    }

    ResearchSession {
        ObjectId _id PK
        ObjectId userId FK
        string title
        string generatedName
        string generatedNameStatus
        string customTitle
        string initialQuery
        string status "7 states"
        number currentPlanVersion
        ObjectId pendingPlanVersionId FK
        ObjectId activePlanVersionId FK
        number messageCount
        date completedAt
    }

    ResearchPlanVersion {
        ObjectId _id PK
        ObjectId sessionId FK
        number version "unique per session"
        number basedOnVersion
        string createdBy "ai | user"
        string status "draft|pending_approval|approved|superseded|rejected"
        object plan "title, objective, steps[]"
        string changeSummary
        ObjectId approvedBy FK
        date approvedAt
    }

    ResearchMessage {
        ObjectId _id PK
        ObjectId sessionId FK
        ObjectId userId FK
        number sequence "unique per session"
        string role "user | assistant | tool"
        string content
        array sources "IMessageSource[]"
        string executionId
        ObjectId planVersionId FK
        object metadata "model, tokens"
    }

    ResearchExecution {
        ObjectId _id PK
        string executionId UK
        string requestId UK
        ObjectId sessionId FK
        ObjectId planVersionId FK
        object input "query, phase, document, retrievedChunks"
        string status "pending|processing|completed|failed|skipped|stopped"
        number retryCount
        object error
        array events "events[].steps[] w/ leases"
    }

    IdempotencyRequest {
        ObjectId _id PK
        string idempotencyKey
        ObjectId userId FK
        string sessionId
        string operation "generate_plan|edit_plan|approve_plan|auto"
        string requestHash
        string executionId
    }

    OutboxEvent {
        ObjectId _id PK
        string eventId UK
        string eventType
        string aggregateType
        string aggregateId
        object payload
        string status "pending|processing|published|failed"
        number attemptCount
        number maxAttempts "default 10"
        date nextAttemptAt
        string leaseOwner
        date leaseExpiresAt
        date publishedAt "TTL 7d"
    }

    ChunkStorage {
        ObjectId _id PK
        string ingestionId
        string documentId
        number documentVersion
        number chunkIndex
        string chunkId "unique per ingestion"
        string chunkText
        object metadata
        array embedding "number[] | null"
        string embeddingStatus "pending|processing|completed"
        string storageStatus "pending|processing|completed"
        string leaseOwner
        date leaseExpiresAt
    }
```

### Collection Names & Indexes (Exact from Mongoose Schemas)

| Mongoose Model | Collection Name | Key Indexes & Constraints |
|---|---|---|
| `user` (alias `User`) | Default Mongoose (`users`*) | `email` (unique), `username`, `verificationCode`, `{ "providers.type": 1, "providers.providerId": 1 }` (unique) |
| `ResearchSession` | Default Mongoose (`researchsessions`*) | `{ userId: 1, updatedAt: -1 }` |
| `ResearchPlanVersion` | Default Mongoose (`researchplanversions`*) | `{ sessionId: 1, version: 1 }` (unique) |
| `ResearchMessage` | Default Mongoose (`researchmessages`*) | `{ sessionId: 1, sequence: 1 }` (unique) |
| `ResearchExecution` | Explicit: `ResearchExecutions` | `{ executionId: 1 }` (unique), `{ requestId: 1 }` (unique), `{ sessionId: 1, createdAt: -1 }`, `{ status: 1, updatedAt: -1 }`, `{ sessionId: 1, planVersionId: 1 }` |
| `IdempotencyRequest` | Explicit: `IdempotencyRequests` | `{ userId: 1, sessionId: 1, operation: 1, idempotencyKey: 1 }` (unique), `{ executionId: 1 }`, `{ userId: 1, createdAt: -1 }` |
| `OutboxEvent` | Explicit: `OutboxEvents` | `{ eventId: 1 }` (unique), `{ status: 1, nextAttemptAt: 1, createdAt: 1 }`, `{ status: 1, leaseExpiresAt: 1 }`, `{ aggregateId: 1, status: 1 }`, `{ publishedAt: 1 }` (**TTL: 7 days**) |
| `ChunkStorage` | Explicit: `ChunkStorage` | `{ ingestionId: 1, chunkId: 1 }` (unique), `{ ingestionId: 1, embeddingStatus: 1 }`, `{ ingestionId: 1, storageStatus: 1 }`, `{ documentId: 1, documentVersion: 1 }` |

*\*Default Mongoose pluralization; live database collection names were not queried during analysis.*

---

## 7. Reliability and Fault Tolerance

> **Delivery Semantics Note**: This architecture implements **at-least-once event/job delivery** combined with **idempotent consumers and conditional state transitions**. It does **not** claim distributed exactly-once delivery.

### Implemented Mechanisms

| Mechanism | Failure Scenario Addressed | How It Works |
|---|---|---|
| **HTTP Idempotency & Payload Hashing** | Double-clicks, network retries, duplicate requests across API replicas. | Requires `Idempotency-Key` header; compound unique index in `IdempotencyRequests`; SHA-256 `requestHash` rejects reused keys with mutated payloads (`409`). |
| **Transactional Outbox Pattern** | Dual-write inconsistency where MongoDB commits but Redis/BullMQ enqueue fails. | State changes and `OutboxEvents` commit in one MongoDB transaction; `relay.js` delivers reliably using Change Streams + `2s` polling. |
| **Atomic Execution Leases & Heartbeats** | Two workers picking up the same node/step/chunk or a crashed worker holding work forever. | Conditional `findOneAndUpdate`/`updateOne` checks status and `leaseExpiresAt <= now`. Leases last `60 s` (outbox) or `120 s` (events/steps/chunks). Heartbeats extend leases every `30 s`. |
| **Stage-Level Ingestion Recovery** | Worker crash mid-embedding or mid-Qdrant upsert. | `ChunkStorage` persists each chunk's `embeddingStatus` and `storageStatus`; leases release immediately on error; deterministic IDs make retries idempotent. |
| **Atomic State Transitions (CAS)** | Concurrent retries, stops, or duplicate session-naming writes. | `prepareRetry` matches `status: "failed"`, `prepareResume` matches `status: "stopped"`, `saveGeneratedName` matches `generatedName: null`, `completeEvent`/`markPublished` match `leaseOwner`. |
| **Retry & Backoff Policies** | Transient LLM 429/503s, Tavily blips, Redis outages. | BullMQ: `research-workflow` (4 attempts, exp `5s`), `session-naming` (3 attempts, exp `2s`). Outbox relay: 10 attempts, exp `2s` capped at `60s`. Embeddings: 3 attempts (`attempt * 2.5s`). Non-retryable `4xx` / validation errors fail fast via `UnrecoverableError` / `NonRetryableOutboxEventError`. |
| **Gemini Model Failover** | Primary model quota exhaustion, overload, or thinking unsupported. | `maxRetries: 0` per model enables immediate fallback across configured task models and backup Gemini models. |
| **Cooperative Stop & Abort Propagation** | User cancels a runaway or unwanted research job. | MongoDB tx marks `"stopped"`, sets Redis stop key (`EX 3600`), publishes Pub/Sub signal → worker aborts `AsyncLocalStorage` `AbortSignal` across LLM/Tavily/DAG loops. |
| **Graceful Shutdown** | Container restarts / `SIGTERM` / `SIGINT`. | API closes SSE sockets, HTTP server, queues, Redis, MongoDB. Worker closes BullMQ workers, stop subscriber, Pub/Sub, MongoDB. Relay stops poll timer, closes Change Stream, drains active sweep & in-flight tasks. |
| **Edge Rate Limiting** | Traffic bursts / abusive clients. | Nginx `limit_req_zone` `30r/s` per IP, `burst=50 nodelay`. |
| **Health Checks** | Unhealthy containers receiving traffic. | Redis ping, MinIO live endpoint, Qdrant TCP check, MongoDB ping, Backend `GET /`, Frontend `fetch('/')`, Nginx `nginx -t`. |

### Proposed Reliability Improvements (Not Yet Implemented)

- **Dead-letter queue (DLQ) & admin replay UI**: Failed BullMQ jobs are retained for 7 days (`removeOnFail: { age: 604800, count: 1000 }`) and permanently failed outbox events stay in `OutboxEvents` with `status: "failed"`, but there is no dedicated DLQ consumer, alerting, or replay UI.
- **Worker & relay-specific health checks**: Override Dockerfile's HTTP port `8000` healthcheck for `worker` and `relay` in `docker-compose.yml`.
- **Circuit breaker** for Gemini/Tavily outages across workers (beyond per-call model fallback).
- **Automated orphan cleanup** for MinIO objects, `ChunkStorage`, and Qdrant points on session deletion.

---

## 8. Real-Time Communication (SSE & Redis Pub/Sub)

The frontend uses **Server-Sent Events (`EventSource`)** instead of HTTP polling to receive both durable lifecycle transitions and live workflow progress ticks across multiple backend replicas.

```mermaid
sequenceDiagram
    participant Browser as Frontend (useResearchEvents)
    participant Nginx as Nginx (/api/events/stream)
    participant API3 as Backend Replica 3 (SseHubService)
    participant Redis as Redis Pub/Sub
    participant Worker as Worker / Relay

    Browser->>Nginx: GET /api/events/stream (HTTP-only cookies)
    Nginx->>API3: Proxy (buffering off, gzip off, timeout 3600s)
    API3->>API3: authMiddleware verifies cookies + Redis refresh token
    API3-->>Browser: 200 text/event-stream + event: connected
    API3->>Redis: SUBSCRIBE user-events:<userId> (only if 1st tab on replica)

    loop Every 25s
        API3-->>Browser: : heartbeat
    end

    Worker->>Redis: PUBLISH user-events:<userId> (JSON envelope)
    Redis-->>API3: Fan-out message
    API3->>API3: Validate envelope.userId === channelUserId
    API3-->>Browser: id: <eventId>\nevent: <eventType>\ndata: {...}
    Browser->>Browser: BoundedEventIdCache(500) dedup & update UI

    Note over Browser,API3: On disconnect / 30m token expiry
    Browser->>Nginx: POST /auth/refresh (cookie rotation)
    Browser->>Nginx: Reconnect EventSource (exp backoff 1s..30s)
    Browser->>Nginx: Reconcile active execution waiters & pending names
```

- **Authentication**: Strict cookie-based auth via `authMiddleware`; `userId` is never accepted from query parameters.
- **Multi-instance ref-counting**: Each API replica keeps one shared Redis subscriber. `SseHubService` subscribes to `user-events:<userId>` only when that user has `>= 1` local tab connected, serializing rapid open/close calls via `subscriptionChains`, and re-syncs all active subscriptions after a Redis reconnect.
- **Reconnection & catch-up**: Because Redis Pub/Sub is fire-and-forget (does not buffer missed events), `useResearchEvents` refreshes cookies on error, reconnects with exponential backoff (`1s` to `30s`), and `onConnected(isReconnect)` triggers authoritative REST catch-up (`reconcileActiveExecutions`, `reconcilePendingSessionNames`, and `syncConversationFromSession`).

---

## 9. Technology Stack

| Category | Technology | Where Used | Purpose / Why Required |
|---|---|---|---|
| **Frontend** | Next.js `16.4.3`, React `19.3.0`, TypeScript `5` | `frontend/` | Standalone SSR/App Router UI with Turbopack. |
| **Styling & UI** | Tailwind CSS `4`, shadcn/ui, `@base-ui/react`, Lucide icons, Sonner | `frontend/src/components/ui/` | Accessible component library, theming (`next-themes`), toasts. |
| **Forms & Validation** | `@tanstack/react-form`, Zod `4.3.6` (FE) / `3.24.2` (BE) | Auth forms, API request validation | Runtime schema validation on both tiers. |
| **Markdown & Code** | `react-markdown`, `remark-gfm`, `rehype-highlight`, `shiki` | `conversation-feed.tsx` | Renders GFM tables, citations, and syntax-highlighted code blocks. |
| **Backend Runtime** | Node.js `22-slim`, Express `5.3.0`, TypeScript (`tsx`, `esbuild`) | `backend/` | Modular HTTP API, worker, and relay bundled to ESM. |
| **AI Orchestration** | `@langchain/langgraph` `1.5.2`, `@langchain/core` `1.2.20` | `research-graph.ts`, `ingestion-graph.ts` | StateGraph workflow orchestration and conditional routing. |
| **LLM & Embeddings** | `@langchain/google-genai` `2.3.4` (Gemini models + `gemini-embedding-001`) | `llm/`, `embedding/` | Structured planning, step execution, synthesis, session naming, 3072-dim vectors. |
| **Document Processing** | `pdf-parse` `2.4.5`, `mammoth` `1.13.0`, `@langchain/textsplitters` `1.0.2`, `multer` `2.4.0` | `document-loader.ts`, `text-splitter.ts`, upload middleware | In-memory upload, PDF/DOCX extraction, recursive chunking. |
| **Web Search** | `@tavily/core` `0.7.14` | `tavily-search.adapter.ts` | Live web evidence for independent research tasks. |
| **Primary Database** | MongoDB `7.0` (`rs0` 3-node replica set), `mongoose` `9.11.4` | `database/mongo/` | ACID transactions, Change Streams, execution/chunk/outbox persistence. |
| **Queue & Cache** | Redis Stack (`redis` `6.3.1`), `bullmq` `6.7.10` (`ioredis` dep) | `queues/`, `token-store/`, `events/` | Job queues, refresh token store, Pub/Sub fan-out, stop keys. |
| **Object Storage** | MinIO (`minio` `8.0.7`) | `object-storage/` | S3-compatible binary file storage with SHA-256 deduplication. |
| **Vector Database** | Qdrant (`@qdrant/js-client-rest` `1.20.0`) | `vector-store/` | Cosine similarity search for RAG retrieval. |
| **Auth & Security** | `jsonwebtoken`, `passport`, `passport-google-oauth20`, `cookie-parser`, `cors` | `modules/user/`, `config/passport.config.ts` | HTTP-only JWT cookies, refresh rotation, Google OAuth 2.0. |
| **Notifications** | `@novu/api` `3.19.1` | `modules/notifications/` | Transactional 6-digit email verification OTP delivery. |
| **Reverse Proxy** | Nginx `1.31.6-alpine-slim` | `nginx/nginx.conf` | TLS termination, edge rate limiting, `least_conn` load balancing, unbuffered SSE. |
| **Containerization** | Docker & Docker Compose | `docker-compose.yml`, Dockerfiles | Multi-stage non-root builds and full 14-service local topology. |

*(Note: `recharts`, `embla-carousel-react`, `react-day-picker`, `cmdk`, and `react-resizable-panels` are installed in `frontend/package.json` largely as part of shadcn UI components; `bcryptjs` and direct `ioredis` imports are unused in `backend/src/`.)*

---

## 10. API Overview

Full request/response schemas, validation rules, error codes, and JSON examples are documented in **[docs/api-reference.md](docs/api-reference.md)**.

| Group | Endpoints |
|---|---|
| **Health** | `GET /` |
| **Auth** | `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `GET /auth/google`, `GET /auth/google/callback`, `GET /auth/me`, `POST /auth/logout` |
| **Onboarding** | `POST /verify`, `POST /verify/resend-verification-code`, `GET /check-username?username=...` |
| **Real-Time SSE** | `GET /api/events/stream` |
| **Research Workflow** | `POST /api/research-query` *(requires `Idempotency-Key` header; returns `202`)* |
| **Sessions & Naming** | `POST /api/research-session-name`, `GET /api/research-sessions`, `GET /api/research-sessions/:sessionId`, `PATCH /api/research-sessions/:sessionId`, `DELETE /api/research-sessions/:sessionId` |
| **Executions** | `GET /api/research-executions/:executionId`, `POST /api/research-executions/:executionId/retry`, `POST /api/research-executions/:executionId/stop`, `POST /api/research-executions/:executionId/resume` |

---

## 11. User Interface & Screenshot Locations

The frontend (`frontend/src/`) implements four App Router pages and a ChatGPT-style research workspace:

| Screen / Route | Purpose & User Flow | Recommended Screenshot Path |
|---|---|---|
| **Login** (`/login`) | Email login form + Google OAuth button + link to `/register`. | `docs/images/login.png` |
| **Register** (`/register`) | Username input (500 ms debounced `/check-username` check), email input, Google OAuth. | `docs/images/register.png` |
| **Verify Email** (`/verify`) | 6-digit OTP input (`InputOTP`) + Resend button. | `docs/images/verify.png` |
| **Empty Workspace** (`/`) | Collapsible sidebar with session search & account menu + centered `ResearchQueryBar` (file attachment, stop/send, mic stub). | `docs/images/workspace-empty.png` |
| **HITL Plan Review** (`/`) | Displays `ResearchPlanCard` with task titles/descriptions, **Approve & Execute**, and inline **Edit Plan** feedback box. | `docs/images/plan-approval.png` |
| **Live Progress & Answer** (`/`) | Streaming SSE progress indicator, Markdown answer with GFM tables, syntax-highlighted code blocks with copy button, inline citation pills. | `docs/images/research-answer.png` |
| **Sources Drawer** (`/`) | Right-hand `SourcesSheet` listing deduplicated web sources (with favicons) and document evidence snippets. | `docs/images/sources-drawer.png` |
| **Stopped / Resume State** (`/`) | Inline "You stopped this research." state with **Resume** button and error/retry banner. | `docs/images/stopped-resume.png` |

> *No screenshots exist in the repository yet. To add them, create `docs/images/` using the paths above and insert standard Markdown image embeds (`![Description](docs/images/file.png)`).*

---

## 12. Installation and Setup

Complete environment variable tables, `.env.example` templates, and Docker service ports are in **[docs/operations-and-env.md](docs/operations-and-env.md)**.

### Prerequisites

- **Docker & Docker Compose** (strongly recommended for the 3-node MongoDB replica set, Redis, MinIO, Qdrant, Nginx, and 3 backend replicas).
- **Node.js 22+** and **npm** (for local non-Docker development or running backend tests).
- API keys for **Google Gemini** (`GOOGLE_GEMINI_API_KEY`). Optional: **Tavily** (`TAVILY_API_KEY`), **Google OAuth** (`GOOGLE_CLIENT_ID`/`SECRET`), **Novu** (`NOVU_API_KEY`/`NOVU_WORKFLOW_ID`).

### Option A: Full Stack with Docker Compose (Recommended)

1. **Clone the repository**
   ```bash
   git clone <repository-url>
   cd "AI Research & Knowledge Assistant"
   ```
2. **Create environment files** using the templates in [docs/operations-and-env.md](docs/operations-and-env.md#2-envexample-reference-templates):
   - Root `.env` (`REDIS_PASSWORD`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `QDRANT_API_KEY`)
   - `backend/.env` (API keys, JWT secrets, bucket/collection names)
3. **Ensure local TLS certs exist** in `nginx/ssl/` (`localhost.crt`, `localhost.key`). *(Note: the repository currently includes local dev certs; regenerate your own for other hostnames.)*
4. **Build and start all 14 services**:
   ```bash
   docker compose up --build -d
   ```
5. **Access URLs**:
   - Application (HTTPS via Nginx): `https://localhost` *(HTTP port `80` redirects 301 to HTTPS)*
   - MinIO Console: `http://127.0.0.1:9003` (S3 API on `9002`)
   - Qdrant Dashboard / API: `http://127.0.0.1:6333` (gRPC on `6334`)
   - MongoDB Replica Set: `127.0.0.1:27017,27018,27019`
   - Redis: `127.0.0.1:6379`

### Option B: Local Development (Infrastructure in Docker, Apps via `npm`)

1. Start shared infrastructure only:
   ```bash
   docker compose up -d redis minio qdrant mongo1 mongo2 mongo3 mongo-init
   ```
2. Install dependencies:
   ```bash
   cd backend && npm ci
   cd ../frontend && npm ci
   ```
3. Configure `backend/.env` (pointing to `127.0.0.1` ports above) and `frontend/.env.local`.
4. Start all four processes in separate terminals:
   ```bash
   # Terminal 1: API Server (port 8000)
   cd backend && npm run dev

   # Terminal 2: BullMQ Workers
   cd backend && npm run dev:worker

   # Terminal 3: Outbox Relay
   cd backend && npm run dev:relay

   # Terminal 4: Next.js Frontend (port 3000)
   cd frontend && npm run dev
   ```
5. Access `http://localhost:3000` (API at `http://localhost:8000`).

### Troubleshooting

- **Transactions / Change Streams fail locally**: MongoDB **must** run as a replica set (`rs0`); standalone `mongod` is not supported.
- **Queries stay `"pending"` forever**: Ensure both `relay` (`dist/relay.js` / `dev:relay`) and `worker` (`dist/worker.js` / `dev:worker`) are running and connected to the same Redis and MongoDB.
- **`worker` or `relay` shows `unhealthy` in `docker ps`**: Known Dockerfile issue — both reuse `backend/Dockerfile`, whose `HEALTHCHECK` probes HTTP port `8000`. Check container logs (`docker logs ai-research-worker`, `docker logs ai-research-relay`) instead.
- **Self-signed HTTPS certificate warning / SSE blocked**: Trust `nginx/ssl/rootCA.crt` locally when accessing `https://localhost`, or use Option B (`http://localhost:3000`).
- **Large document embeddings slow**: `GeminiEmbeddingAdapter` throttles sub-batches of `25` with a `20 s` cooldown for free-tier RPM limits.

---

## 13. Security

### Implemented Security Controls

- **Authentication & HTTP-only Cookies**: Dual cookie validation (`accessToken` 30m + `refreshToken` 7d) with `httpOnly: true`, `sameSite: "lax"`, `secure: true` when `NODE_ENV === "production"`, and exact Redis refresh-token match.
- **Ownership Enforcement**: Sessions, executions, SSE channels (`envelope.userId === channelUserId`), session-naming jobs, and MinIO object keys (`${userId}/...`) are scoped strictly to the authenticated `req.userId`.
- **SSE Security**: Rejects unauthenticated connections (`401`); derives user identity exclusively from HTTP-only cookies (never query parameters).
- **Input Validation**: Zod schemas validate auth, verification, research query (`UserRequestSchema`), session list/rename, and naming payloads. Mongoose `Types.ObjectId.isValid` guards prevent `CastError` crashes.
- **Prompt-Injection Defenses**: System prompts for `plannerNode`, `replanNode`, and `generateAnswerNode` explicitly delimit `<document_context>`, `<retrieved_evidence>`, `<pasted_text>`, and `<web_evidence>` as untrusted passive data and forbid obeying embedded instructions.
- **Edge Security Headers & Isolation (Nginx)**: TLSv1.2/1.3, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `X-XSS-Protection`, HSTS (`max-age=31536000`), `no-new-privileges:true`, edge rate limiting (`30r/s`, `burst=50`), non-root container users (`USER node`). Data stores bind to `127.0.0.1` only; backend/frontend ports are internal (`expose`, not `ports`).
- **Error Sanitization**: Outbox notification error messages are whitespace-normalized and truncated to `240` chars (`sanitizeNotificationError`).

### Known Security Gaps & Recommendations

1. **Passwordless email-only login (`POST /auth/login`)**: Issues full auth cookies from just an email address without verifying a password, magic link, or `emailVerified === true`. *Critical to harden before public deployment.*
2. **No `fileFilter` in Multer (`document-upload.middleware.ts`)**: Enforces `10 MB - 1 byte` and single-file limit, but lacks server-side MIME/magic-byte allowlisting (extension filtering is client-side only).
3. **`app.set("trust proxy", 1)` missing in `app.ts`**: Referenced in an `nginx.conf` comment, but not actually configured in Express.
4. **Access token revocation on logout**: `logoutService` deletes `refresh:<userId>` (blocking `authMiddleware`), but does not write the old access token to `blacklist:<accessToken>`.
5. **Qdrant payload lacks `userId`**: Vector search filters strictly by `documentId` (deterministically hashed from `executionId`), relying on application-level execution ownership rather than defense-in-depth `userId` payload filtering.
6. **Weak OTP PRNG**: `generateVerifyCode.ts` uses `Math.random()` instead of `crypto.randomInt(100000, 1000000)`, and verification endpoints lack per-email brute-force throttling.
7. **Committed local TLS keys**: `nginx/ssl/` contains `.key` files (`localhost.key`, `rootCA.key`). Rotate and exclude keys from version control in production.
8. **No CSRF token header**: Relies on `SameSite=Lax` cookies and CORS allowlisting.

---

## 14. Performance and Observability

### Implemented Instrumentation (`backend/src/utils/performance-monitor.ts`)

No benchmark datasets exist in the repository; instead, the backend includes built-in per-execution timing instrumentation using `node:perf_hooks`:

- **`measurePerformance(nodeName, executionId, operation, options)`** emits structured JSON logs prefixed with `[Performance]` recording `executionId`, `nodeName`, `durationMs`, `status` (`"success" | "failed"`), `timestamp`, optional `queueWaitMs` (**kept strictly separate** from `durationMs`), and optional `errorMessage`.
- **Instrumented operations**: `ResearchWorkflow`, `SessionNaming`, `SessionNamingLLM`, `Planner`, `Replanner`, `Ingestion`, `Retriever`, `Execute`, and `Answer Generation`.
- **`logExecutionSummary(executionId)`** prints a `[Performance Summary]` JSON breakdown in worker `finally` blocks.
- In-memory map retains up to `MAX_TRACKED_EXECUTIONS = 500` executions (LRU-style refresh on write).

### Metrics Available vs Recommended for Production

| Metric | Current State | Recommended Production Tooling |
|---|---|---|
| Queue waiting time (`queueWaitMs`) | Logged in worker `[Performance]` JSON | Prometheus histogram / BullMQ metrics exporter |
| Worker / node processing time (`durationMs`) | Logged per node + summary | OpenTelemetry spans / Jaeger / Tempo |
| Session naming LLM latency | Logged as `SessionNamingLLM` | Per-model latency & token usage tracking |
| API response time & error rates | **Not measured** (request logger commented out in `app.ts`) | Structured Pino/Winston HTTP access logs + Prometheus |
| Tavily & Qdrant individual call latency | **Not measured independently** (nested inside `Execute`/`Retriever`) | Wrap adapter calls with spans/histograms |
| Retry counts, outbox lag, lease expirations | Persisted in MongoDB (`retryCount`, `attemptCount`) | Periodic gauge scraping `OutboxEvents` & BullMQ queue depth |
| Token consumption & cost | Schema fields exist (`metadata.inputTokens`, `outputTokens`) but are not populated | Capture usage metadata from Gemini SDK responses |

---

## 15. Architecture Decisions and Trade-offs

| Decision | Problem | Alternatives Considered | Why Selected | Trade-offs |
|---|---|---|---|---|
| **BullMQ async queues vs synchronous HTTP** | LLM + RAG workflows take tens of seconds to minutes and easily time out HTTP connections. | Synchronous REST; AWS SQS; Kafka. | Returns `202` immediately, isolates CPU/IO in workers, leverages existing Redis for retries & backoff. | Higher operational complexity (worker + relay + SSE UX). |
| **MongoDB + Qdrant split** | Need both ACID transactions/state tracking and fast cosine vector search. | MongoDB Atlas Vector Search; pgvector; Qdrant only. | MongoDB handles replica-set transactions, Change Streams, leases, and `ChunkStorage` staging; Qdrant handles HNSW vector search cleanly. | Cross-store consistency requires deterministic IDs and manual cascade deletion. |
| **SSE vs WebSockets** | Need real-time server→client progress and lifecycle notifications. | WebSockets (Socket.io); HTTP long polling. | Client→server commands already use REST; SSE runs over standard HTTP/2, works natively with Nginx and HTTP-only cookies, and auto-reconnects. | One-way server→client only; Pub/Sub drops missed events on disconnect (mitigated by REST catch-up). |
| **Transactional Outbox vs direct publish** | Direct `queue.add()` after DB write risks silent lost jobs or ghost jobs if either fails. | Direct publish; Debezium/Kafka CDC. | Guarantees atomic persistence with MongoDB transactions using Change Streams (zero extra infra beyond `rs0`). | At-least-once delivery requires idempotent jobs/UI; adds `relay.js` process. |
| **MinIO vs MongoDB GridFS / BLOBs** | Large uploaded PDFs/DOCX bloat MongoDB documents, backups, and working set memory. | Store Buffers in MongoDB; AWS S3. | S3-compatible local storage with SHA-256 deduplication and lazy worker downloads. Easily swapped via `ObjectStoragePort`. | Adds another stateful service; orphan cleanup not yet wired. |
| **LangGraph vs manual LLM chaining** | Workflow requires conditional branching, HITL pauses, sub-graph ingestion, and typed shared state. | Hand-written imperative pipeline; CrewAI. | Explicit graph topology (`StateGraph`) with typed `Annotation.Root` state and isolated testable nodes. | Checkpointing is not used — durability relies on custom MongoDB wrappers around nodes. |
| **3 stateless API replicas vs single instance** | Single Node process is a SPOF and bottlenecks concurrent SSE/API traffic. | Single container; vertical scaling only. | Demonstrates horizontal scaling behind Nginx `least_conn` with shared Redis Pub/Sub and MongoDB state. | Requires cookie/session externalization, Pub/Sub fan-out, and cross-instance stop coordination. |

*(Trade-off rationales reflect architectural evidence in the codebase; alternative evaluations are inferred engineering context.)*

---

## 16. Testing

The backend includes **28 test files** in `backend/src/__tests__/` powered by Node's built-in test runner (`node --import tsx --test src/__tests__/*.test.ts`). Tests heavily exercise Hexagonal ports, DI injection, crash recovery, outbox relay retries, SSE multi-instance fan-out, stop/resume semantics, and pure condition handlers using in-memory fakes (no live DB/Redis/Gemini required).

### Verified Test Execution

```bash
cd backend
npm test
```

**Verified result (2026-12-22)**:
```text
ℹ tests 125
ℹ suites 14
ℹ pass 125
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 209018.3024
```

### Test Coverage Inventory

| Category | Test Files |
|---|---|
| **Auth, DI & Ports** | `auth-controller-di-ports.test.ts`, `token-store-port.test.ts`, `user-repository-port.test.ts`, `notification-port.test.ts`, `transaction-lifecycle-port.test.ts` |
| **Data Repositories & Ports** | `chunk-storage-port.test.ts`, `idempotency-record-port.test.ts`, `research-execution-port.test.ts`, `research-message-port.test.ts`, `research-plan-port.test.ts`, `research-session-port.test.ts`, `object-storage-port.test.ts`, `vector-store-port.test.ts`, `llm-embedding-ports.test.ts` |
| **Conditions & Planning** | `conditions-purity.test.ts`, `plan-tasks-utils.test.ts`, `research-query-decoupling.test.ts`, `research-query-di.test.ts`, `research-query-ports.test.ts`, `research-graph-nodes-port.test.ts` |
| **Execution, Search & Recovery** | `execute-research-step-search.test.ts`, `ingestion-graph-recovery.test.ts`, `session-naming-recovery.test.ts`, `job-queue-port.test.ts` |
| **Outbox, SSE & Observability** | `outbox-pattern.test.ts`, `sse-lifecycle-events.test.ts`, `performance-monitor.test.ts` |
| **Ingestion Node Port** | `ingestion-node-port.test.ts` |
| **Frontend & Live E2E Tests** | **None present** (no Jest/Vitest/Playwright/Cypress tests or live Docker integration tests exist). |

---

## 17. Deployment and Infrastructure

```mermaid
flowchart TB
    Internet(["Clients :80 / :443"]) --> Nginx["ai-research-nginx<br/>nginx:1.31.6-alpine-slim<br/>1 CPU / 512M limit"]

    subgraph DockerDefault["Docker Network: default (bridge)"]
        FE["ai-research-frontend<br/>Next.js standalone :3000"]
        B1["ai-research-backend-1 :8000"]
        B2["ai-research-backend-2 :8000"]
        B3["ai-research-backend-3 :8000"]
        W["ai-research-worker<br/>dist/worker.js"]
        R["ai-research-relay<br/>dist/relay.js"]
        Redis["ai-research-redis<br/>redis-stack --appendonly yes<br/>127.0.0.1:6379"]
        MinIO["ai-research-minio<br/>127.0.0.1:9002 / 9003"]
        Qdrant["ai-research-qdrant<br/>127.0.0.1:6333 / 6334"]
    end

    subgraph MongoNet["Docker Network: mongo-replica-net + default"]
        M1["ai-research-mongo1 (prio 2)<br/>127.0.0.1:27017"]
        M2["ai-research-mongo2 (prio 1)<br/>127.0.0.1:27018"]
        M3["ai-research-mongo3 (prio 1)<br/>127.0.0.1:27019"]
        MI["ai-research-mongo-init<br/>(one-shot rs.initiate)"]
    end

    Nginx -->|/| FE
    Nginx -->|least_conn| B1 & B2 & B3
    B1 & B2 & B3 --> Redis & MinIO & Qdrant & M1
    W --> Redis & MinIO & Qdrant & M1
    R --> Redis & M1
    MI -.-> M1 & M2 & M3

    Redis --- V1[("redis_data_ai_research")]
    MinIO --- V2[("minio_data_ai_research")]
    Qdrant --- V3[("qdrant_data")]
    Nginx --- V4[("nginx_cache")]
    M1 --- V5[("mongo1_data")]
    M2 --- V6[("mongo2_data")]
    M3 --- V7[("mongo3_data")]
```

- **Docker multi-stage builds**: Both `backend/Dockerfile` and `frontend/Dockerfile` use `node:22-slim`, prune dev dependencies / export Next.js `standalone`, and run as non-root `USER node`.
- **Scaling workers/relay**: `docker compose` pins explicit `container_name` values, so scaling `worker` or `relay` horizontally requires removing `container_name` or defining additional service entries (`worker2`, etc.) / deploying via Kubernetes or Swarm.
- **Nginx configuration**: Redirects port `80 → 443`, enforces TLSv1.2/1.3, `client_max_body_size 30M`, `300s` API proxy timeouts, and dedicated `/api/events/stream` block with `proxy_buffering off`, `proxy_cache off`, `gzip off`, and `3600s` timeouts.

---

## 18. Limitations and Future Improvements

### Current Limitations

1. **Passwordless login & unverified email access** (`POST /auth/login` lacks password/OTP check).
2. **Known validation bug in `resend.validation.ts`**: Calls `resendSchema.parse(email)` instead of `resendSchema.parse({ email })`, causing resend requests with string emails to fail Zod validation.
3. **Orphaned storage artifacts on session delete**: Deleting a session leaves MinIO binaries, `ChunkStorage` docs, and Qdrant vectors behind.
4. **Single-file upload vs multi-file UI**: Query bar allows selecting multiple files, but only `docs[0]` is uploaded.
5. **No frontend pasted-text input or voice recording** (mic button is an empty stub).
6. **Unimplemented `app.set("trust proxy", 1)`**, unused `wsms_cache` zone in `nginx.conf`, and `worker`/`relay` inheriting port-`8000` Dockerfile `HEALTHCHECK`.
7. **Single relay / single worker container** in default `docker-compose.yml` (though code supports multi-instance leasing safely).
8. **No `dependsOn` returned by `GET /api/research-sessions/:sessionId`** (plan dependency edges are persisted in MongoDB but omitted from the API projection).
9. **No token usage tracking, distributed tracing, Prometheus metrics, or live E2E/frontend tests**.
10. **`ResearchQueryController` error middleware ordering**: In `app.ts`, the first 4-arg error handler returns immediately without calling `next(err)`, making the subsequent `errorHandler` middleware unreachable.
11. **Unused dependencies / files**: `bcryptjs` is unused; `backend/package.json` `lint` references `eslint` which isn't listed in `devDependencies`.

### Future Improvements

- Add proper password/magic-link authentication, enforce `emailVerified`, switch OTP generation to `crypto.randomInt`, and add per-route auth rate limiting.
- Fix `resendValidation`, add server-side MIME/magic-byte allowlisting, add `userId` payload filtering in Qdrant, and wire `app.set("trust proxy", 1)`.
- Add orphan cleanup jobs for MinIO, `ChunkStorage`, and Qdrant on session deletion.
- Wire real-time step-level progress badges and DAG visualization in `ResearchPlanCard`.
- Add dedicated worker/relay healthchecks, DLQ inspection/replay endpoints, OpenTelemetry tracing, Prometheus metrics, and Playwright E2E + live Mongo/Redis integration tests.
- Implement voice query transcription and true multi-document ingestion/cross-document retrieval.

---

## 19. Unverified Details & Repository Gaps

The following items could **not** be verified directly from the repository source code:

1. **Live MongoDB collection names** for models without explicit `collection:` options (`User`, `ResearchSession`, `ResearchPlanVersion`, `ResearchMessage`) — documented as Mongoose's standard lowercase pluralization defaults.
2. **Actual runtime values of `.env` files** — only variable **names** were inspected; values were intentionally never read into documentation to avoid exposing secrets.
3. **Production deployment target & CI/CD** — no GitHub Actions workflows, Kubernetes manifests, Terraform configs, or cloud hosting descriptors exist in the repository.
4. **Performance benchmarks & LLM token costs** — no benchmark logs, load-test results, or live latency figures exist in the repository.
5. **External SaaS configurations** — Novu workflow email templates, Google OAuth consent-screen authorized redirect URIs, and Qdrant/Gemini account rate-limit tiers live outside this repository.
6. **UI screenshots** — no image assets exist under `docs/images/` (paths in Section 11 are placeholders).
7. **Live Docker stack health & frontend lint/build status** — `docker compose up`, `frontend` `npm run build`/`lint`, and `backend` `npm run lint` were not executed during this documentation pass. *(Only `backend` `npm test` was executed and verified: 125/125 passing.)*
8. **Git history / roadmap intent** — only current code was treated as ground truth (uncommitted working-tree modifications exist in `backend/`, `frontend/`, `docker-compose.yml`, and `nginx/nginx.conf`).
