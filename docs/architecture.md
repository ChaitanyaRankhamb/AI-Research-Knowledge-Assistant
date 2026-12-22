# Architecture, HLD, LLD & Ports/Adapters Reference

> Supplementary engineering documentation for **AI Research & Knowledge Assistant**.
> For the project overview, quick start, and summary diagrams, return to [README.md](../README.md).

---

## Table of Contents

1. [High-Level Design (HLD)](#1-high-level-design-hld)
2. [Ports & Adapters (Hexagonal Architecture / DI Matrix)](#2-ports--adapters-hexagonal-architecture--di-matrix)
3. [Low-Level Design (LLD) by Component](#3-low-level-design-lld-by-component)
   - [3.1 API Server (`app.ts`) & Middleware](#31-api-server-appts--middleware)
   - [3.2 Research Query Intake & Idempotency (`ResearchQueryService`)](#32-research-query-intake--idempotency-researchqueryservice)
   - [3.3 Outbox Relay & Dispatcher (`relay.ts`)](#33-outbox-relay--dispatcher-relayts)
   - [3.4 BullMQ Queues & Worker Runtime (`worker.ts`)](#34-bullmq-queues--worker-runtime-workerts)
   - [3.5 Research Workflow Worker (`research-workflow.worker.ts`)](#35-research-workflow-worker-research-workflowworkerts)
   - [3.6 Research Graph (`ResearchGraphWorkflow`)](#36-research-graph-researchgraphworkflow)
   - [3.7 Document Ingestion Graph (`IngestionGraphWorkflow`)](#37-document-ingestion-graph-ingestiongraphworkflow)
   - [3.8 Vector Store & Retrieval (`QdrantVectorStoreAdapter`, `retrievalNode`)](#38-vector-store--retrieval-qdrantvectorstoreadapter-retrievalnode)
   - [3.9 Object Storage & Deduplication (`FileService`, `MinioObjectStorageAdapter`)](#39-object-storage--deduplication-fileservice-minioobjectstorageadapter)
   - [3.10 Session Naming Pipeline (`ResearchSessionNameService`, `session-naming.worker.ts`)](#310-session-naming-pipeline-researchsessionnameservice-session-namingworkerts)
   - [3.11 Real-Time SSE & Redis Pub/Sub (`SseHubService`, `RedisProgressNotifierAdapter`)](#311-real-time-sse--redis-pubsub-ssehubservice-redisprogressnotifieradapter)
   - [3.12 Cooperative Stop & Resume (`ResearchExecutionService`, `execution-abort.ts`)](#312-cooperative-stop--resume-researchexecutionservice-execution-abortts)
   - [3.13 Authentication & Session Store (`authMiddleware`, `RedisTokenStoreAdapter`, `JwtTokenSignerAdapter`)](#313-authentication--session-store-authmiddleware-redistokenstoreadapter-jwttokensigneradapter)
   - [3.14 Frontend Workspace (`ResearchWorkspace` & Custom Hooks)](#314-frontend-workspace-researchworkspace--custom-hooks)
4. [End-to-End Request-to-Result Execution Trace](#4-end-to-end-request-to-result-execution-trace)

---

## 1. High-Level Design (HLD)

The backend is organized as a **modular monolith with three independently deployable runtime processes** built from the same TypeScript codebase (`backend/package.json` esbuild bundles `src/app.ts`, `src/worker.ts`, and `src/relay.ts` into `dist/`):

```mermaid
flowchart TB
    subgraph Client["Presentation Tier"]
        FE["Next.js 16 Frontend<br/>(frontend/)"]
    end

    subgraph Edge["Edge / Reverse Proxy"]
        NGX["Nginx 1.31.6<br/>TLS, Rate Limit, least_conn"]
    end

    subgraph API["API Process (dist/app.js) x3"]
        AUTH["Auth / Verify / CheckUsername"]
        RQ["Research Query Module<br/>(HTTP Intake + Idempotency)"]
        RS["Research Session Module<br/>(History CRUD)"]
        RE["Research Execution Module<br/>(Status / Retry / Stop / Resume)"]
        RSN["Session Name Module"]
        EVT["SSE Hub Service<br/>(GET /api/events/stream)"]
    end

    subgraph Relay["Relay Process (dist/relay.js)"]
        OR["OutboxRelayService<br/>(Change Stream + Polling)"]
        OD["OutboxEventDispatcher"]
    end

    subgraph Worker["Worker Process (dist/worker.js)"]
        RWW["research-workflow Worker<br/>(concurrency: 5)"]
        SNW["session-naming Worker<br/>(concurrency: 5)"]
        RG["ResearchGraphWorkflow<br/>(LangGraph)"]
        IG["IngestionGraphWorkflow<br/>(LangGraph 4-node)"]
    end

    subgraph Infra["Shared Infrastructure"]
        MONGO[("MongoDB 7.0 rs0<br/>3-node Replica Set")]
        REDIS[("Redis Stack<br/>BullMQ + Tokens + Pub/Sub + Stop Keys")]
        MINIO[("MinIO<br/>S3 Object Storage")]
        QDRANT[("Qdrant<br/>Vector DB (Cosine)")]
    end

    subgraph Ext["External SaaS APIs"]
        GEMINI["Google Gemini<br/>(LLM + Embeddings)"]
        TAVILY["Tavily Search API"]
        NOVU["Novu Notification API"]
        GOAUTH["Google OAuth 2.0"]
    end

    FE -->|HTTPS / SSE| NGX
    NGX -->|least_conn| API
    NGX --> FE

    AUTH --> MONGO
    AUTH --> REDIS
    AUTH --> NOVU
    AUTH --> GOAUTH

    RQ --> MINIO
    RQ --> MONGO
    RS --> MONGO
    RS --> REDIS
    RE --> MONGO
    RE --> REDIS
    RSN --> MONGO
    RSN --> REDIS
    EVT <-->|Pub/Sub| REDIS

    MONGO -->|Change Stream + Poll| OR
    OR --> OD
    OD -->|Enqueue Jobs| REDIS
    OD -->|Publish Lifecycle Events| REDIS

    REDIS -->|Dequeue Jobs| RWW
    REDIS -->|Dequeue Jobs| SNW
    RWW --> RG
    RG --> IG
    IG --> MINIO
    IG --> MONGO
    IG --> GEMINI
    IG --> QDRANT
    RG --> QDRANT
    RG --> TAVILY
    RG --> GEMINI
    RG --> MONGO
    RWW -->|Progress + Stop Signal| REDIS
    SNW --> GEMINI
    SNW --> MONGO
```

### Runtime Separation Rationale

- **`dist/app.js` (HTTP API, 3 replicas behind Nginx)**: Stateless Express 5 instances serving REST endpoints and SSE streams. Never executes LLM calls or document parsing in the HTTP request path for research queries — it validates, optionally uploads files to MinIO, atomically commits MongoDB state + outbox events, and returns `202 Accepted`.
- **`dist/relay.js` (Outbox Relay, 1 container in Compose)**: Watches `OutboxEvents` via MongoDB Change Streams (plus 2 s polling fallback), atomically claims pending events with 60 s leases, and dispatches either BullMQ jobs or Redis Pub/Sub lifecycle notifications.
- **`dist/worker.js` (Background Worker, 1 container in Compose, concurrency 5 per queue)**: Executes CPU/IO-intensive LangGraph research workflows, 4-node document ingestion, web searches, LLM synthesis, and AI session title generation. Scales independently from API replicas.

---

## 2. Ports & Adapters (Hexagonal Architecture / DI Matrix)

The backend consistently decouples domain logic and orchestration from concrete SDKs/drivers through TypeScript port interfaces and composition-boundary `index.ts` files. Most services and controllers expose factory functions or constructor dependency injection so unit tests run purely with in-memory fakes.

| Domain Capability | Port Interface | Concrete Adapter / Implementation | Composition Boundary |
|---|---|---|---|
| Database Lifecycle | `DatabaseLifecycle` | `mongoDatabaseLifecycle` | `backend/src/database/index.ts` |
| Transactions | `TransactionRunner` | `runMongoTransaction` (`w: "majority", j: true`) | `backend/src/database/index.ts` |
| User Repository | `UserRepository` | `MongoUserRepository` | `backend/src/database/index.ts` |
| Research Session Repo | `IResearchSessionRepository` | `MongoResearchSessionRepository` | `backend/src/database/index.ts` |
| Research Message Repo | `IResearchMessageRepository` | `MongoResearchMessageRepository` | `backend/src/database/index.ts` |
| Plan Version Repo | `IResearchPlanVersionRepository` | `MongoResearchPlanVersionRepository` | `backend/src/database/index.ts` |
| Research Execution Repo | `IResearchExecutionRepository` | `MongoResearchExecutionRepository` | `backend/src/database/index.ts` |
| Idempotency Repo | `IIdempotencyRecordRepository` | `MongoIdempotencyRecordRepository` | `backend/src/database/index.ts` |
| Outbox Event Repo | `IOutboxEventRepository` | `MongoOutboxEventRepository` | `backend/src/database/index.ts` |
| Chunk Storage Repo | `IChunkStorageRepository` | `MongoChunkStorageRepository` | `backend/src/database/index.ts` |
| LLM Provider | `LlmPort` | `GeminiLlmAdapter` (`@langchain/google-genai`) | `backend/src/modules/research-query/llm/index.ts` |
| Embeddings | `EmbeddingPort` | `GeminiEmbeddingAdapter` (`gemini-embedding-001`) | `backend/src/modules/research-query/langchain/embedding/index.ts` |
| Vector Store | `VectorStorePort` | `QdrantVectorStoreAdapter` (`@qdrant/js-client-rest`) | `backend/src/modules/research-query/langchain/vector-store/index.ts` |
| Web Search | `WebSearchPort` | `TavilySearchAdapter` (`@tavily/core`) | `backend/src/modules/research-query/search/index.ts` |
| Object Storage | `ObjectStoragePort` / `DocumentFileStoragePort` | `MinioObjectStorageAdapter` + `FileService` | `backend/src/modules/research-query/object-storage/index.ts` |
| Document Loading | `DocumentLoaderPort` | `DocumentLoader` (`pdf-parse`, `mammoth`, UTF-8) | `backend/src/modules/research-query/langchain/document-loader.ts` |
| Text Splitting | `TextSplitterPort` | `TextSplitterService` (`RecursiveCharacterTextSplitter`) | `backend/src/modules/research-query/langchain/text-splitter.ts` |
| Job Queues | `ResearchWorkflowQueuePort` / `SessionNamingQueuePort` | `BullMqResearchWorkflowQueueAdapter` / `BullMqSessionNamingQueueAdapter` | `backend/src/queues/index.ts` |
| Worker Runtime | `JobWorkerRunnerPort` | `BullMqWorkerRunnerAdapter` | `backend/src/queues/index.ts` |
| Outbox Dispatch | `OutboxDispatcherPort` | `OutboxEventDispatcher` | `backend/src/outbox/index.ts` |
| Pub/Sub | `PubSubPublisherPort` / `PubSubSubscriberPort` / `LifecycleEventPublisherPort` | `RedisPubSubPublisherAdapter` / `RedisPubSubSubscriberAdapter` | `backend/src/modules/events/index.ts` |
| Progress Notifications | `ResearchProgressNotifierPort` | `RedisProgressNotifierAdapter` | `backend/src/modules/events/index.ts` |
| Stop Signal | `ExecutionStopSignalPort` | `RedisExecutionStopSignalAdapter` | `backend/src/modules/events/index.ts` |
| Token Signer | `TokenSignerPort` | `JwtTokenSignerAdapter` (`jsonwebtoken`) | `backend/src/modules/token-signer/index.ts` |
| Token Store | `TokenStorePort` | `RedisTokenStoreAdapter` (`redis`) | `backend/src/modules/token-store/index.ts` |
| Notifications | `NotificationPort` | `NovuNotificationAdapter` (`@novu/api`) | `backend/src/modules/notifications/index.ts` |

> Note: `ResearchGraphNodes` and `ResearchQueryService` additionally accept injected `ResearchGraphNodesPort`, `ResearchWorkflowRunnerPort`, `IngestionWorkflowRunnerPort`, and `IngestionWorkflowFactory` ports.

---

## 3. Low-Level Design (LLD) by Component

### 3.1 API Server (`app.ts`) & Middleware

1. **Responsibility**: Bootstraps MongoDB, Redis token store, Redis Pub/Sub subscriber, and MinIO bucket initialization; configures CORS, body parsing, cookies, Passport Google OAuth, routes, global error handling, HTTP timeouts, and graceful shutdown.
2. **Input / Output**: Incoming HTTP requests on port `8000` (hardcoded `app.listen(8000)` in `src/app.ts`) → JSON responses or long-lived `text/event-stream`.
3. **Internal Processing**:
   - Loads `.env.production` when `NODE_ENV === "production"`, else `.env`.
   - Awaits `connectDatabase()`, `tokenStoreProvider.connect()`, `pubSubSubscriber.connect()`, `objectStorageProvider.initialize()` before listening.
   - Allowed CORS origins: `http://localhost:3000`, `http://127.0.0.1:3000`, and `new URL(process.env.FRONTEND_URL).origin` (if set), with `credentials: true`.
   - Parses JSON and URL-encoded bodies up to `10mb`.
   - Mounts `/auth`, `/verify`, `/check-username`, and `/api` routers.
   - Sets `server.setTimeout(300000)` (5 min), `keepAliveTimeout = 65000`, `headersTimeout = 66000`.
4. **Dependencies**: Database lifecycle, `tokenStoreProvider`, `pubSubSubscriber`, `objectStorageProvider`, `sseHubService`, `closeQueues`, Passport config, route modules.
5. **Data Flow**: Request → CORS → Cookie/Body parsers → Passport init → Router → Middleware (`authMiddleware`, `documentUpload`) → Controller → Service → JSON/SSE response.
6. **Database Interactions**: Connects to MongoDB replica set (`maxPoolSize: 50`, `minPoolSize: 10`). No direct queries in `app.ts`.
7. **Error Handling**: Registers an Express 4-arg handler using `parseApiError()` and `failureResponse()`. Because it returns directly without calling `next(err)`, the subsequent `errorHandler` middleware registered right after it is currently unreachable for errors caught by the first handler.
8. **Retry & Recovery**: `SIGINT`/`SIGTERM` trigger `shutdown()`, which closes all SSE streams, closes HTTP server, closes BullMQ queues, disconnects Redis Pub/Sub and token store, and disconnects MongoDB. Note: `process.on("uncaughtException")` and `unhandledRejection` log errors without forcing shutdown in `app.ts`.

---

### 3.2 Research Query Intake & Idempotency (`ResearchQueryService`)

1. **Responsibility**: Accepts `generate_plan`, `edit_plan`, and `approve_plan` requests, enforces idempotency with payload-hash verification, uploads new documents to MinIO outside DB transactions, atomically commits session/execution/plan-approval/idempotency/outbox records, and returns `202 Accepted`.
2. **Input / Output**:
   - Input: `userId`, optional `query`, `pastedText`, `req.file` (`document`), `conversationHistory`, `action`, `userPlanEdits`, `researchPlan`, `sessionId`, `executionId`, `requestId`, `Idempotency-Key` header.
   - Output: `{ accepted: true, status, planApprovalStatus, sessionId, executionId, requestId }` (plus `answer` and `planVersionId` when replaying a completed idempotent execution).
3. **Internal Processing**:
   - Controller computes `requestHash = SHA-256` over canonical JSON of action, trimmed query/pastedText/userPlanEdits, sessionId, executionId, researchPlan, conversationHistory, and uploaded file `{ originalname, mimetype, size, contentHash }`.
   - Service requires non-empty `Idempotency-Key` (`400` if missing).
   - Fast-path `idempotencyRecords.findByScope({ idempotencyKey, userId, sessionId, operation })`. On hit, calls `assertMatchingPayload(requestHash)` (`409` on mismatch) and replays current execution status (or auto-retries if status is `failed`).
   - Uploads new files to MinIO **before** starting the MongoDB transaction (reusing existing document metadata on `edit_plan` if attached to parent pending plan execution; skipping upload on `approve_plan`).
   - Runs `runTransaction`: resolves/creates session + user message (`ResearchQuerySessionService`), finds or creates `ResearchExecution`, optionally calls `planService.approvePendingPlan()` for `approve_plan`, copies persisted ingestion metadata (`ingestedDocumentId`, `ingestionStatus`, `retrievedChunks`) onto `input`, sets status `"pending"`, inserts `IdempotencyRequest`, and inserts `researchRequested` (+ `researchSessionCreated` for new sessions without a generated name) into `OutboxEvents`.
4. **Dependencies**: `researchSessionRepo`, `researchMessageRepo`, `researchPlanVersionRepo`, `researchExecutionRepo`, `idempotencyRecordRepo`, `outboxEventRepo`, `runInTransaction`, `researchQuerySessionService`, `researchQueryDocumentService`, `researchQueryPlanService`, `researchQueryWorkerService`, `researchExecutionService.retry`.
5. **Data Flow**: HTTP `POST /api/research-query` → Zod validation → Hash → Fast-path idempotency check → MinIO upload (if needed) → MongoDB ACID transaction → `202 Accepted`.
6. **Database Interactions**: Reads/writes `researchsessions`, `researchmessages`, `researchplanversions`, `ResearchExecutions`, `IdempotencyRequests`, `OutboxEvents`.
7. **Error Handling**: Maps duplicate `IdempotencyRequest` key (`11000`) to `DuplicateIdempotencyRecordError`, re-reads winner record, verifies payload hash, and replays winner state. Rejects cross-session `executionId`/`requestId` (`409`) and missing inputs (`400`).
8. **Retry & Recovery**: Replaying an idempotent request whose linked execution is `failed` triggers `researchExecutionService.retry()` (CAS guarded by `prepareRetry`, tolerating concurrent retries). Replaying a `processing`/`completed` execution returns the existing state without re-enqueueing.

---

### 3.3 Outbox Relay & Dispatcher (`relay.ts`)

1. **Responsibility**: Reliably delivers committed `OutboxEvents` from MongoDB to BullMQ queues (work commands) and Redis Pub/Sub (durable SSE lifecycle notifications).
2. **Input / Output**:
   - Input: Newly inserted MongoDB `OutboxEvents` documents (via Change Stream) and periodic sweeps of ready/expired-lease events.
   - Output: BullMQ jobs (`research-workflow`, `session-naming`) or Redis Pub/Sub JSON envelopes on `user-events:<userId>`.
3. **Internal Processing**:
   - Opens a MongoDB Change Stream on `OutboxEvents` filtering `{ $match: { operationType: "insert" } }` with `fullDocument: "updateLookup"`.
   - Runs an immediate `sweepOnce()` on startup, then schedules sweeps every `OUTBOX_POLL_INTERVAL_MS` (default `2000` ms), claiming up to `maxBatchesPerSweep = 5` batches of `OUTBOX_BATCH_SIZE` (default `20`) events per sweep.
   - Atomic claiming uses `findOneAndUpdate` with 60 s lease (`OUTBOX_LEASE_MS = 60_000`), incrementing `attemptCount`.
   - `OutboxEventDispatcher` routes:
     - `researchRequested` → `researchWorkflowQueue.enqueue`
     - `researchSessionCreated` / `sessionNamingRequested` → `sessionNamingQueue.enqueue`
     - `planGenerated`, `replanGenerated`, `planApproved`, `researchCompleted`, `researchFailed`, `researchStopped`, `sessionNamed`, `sessionNamingFailed` → `pubSubPublisher.publishLifecycleEvent`
4. **Dependencies**: `outboxEventRepo`, `startOutboxChangeStream`, `OutboxEventDispatcher`, `researchWorkflowQueue`, `sessionNamingQueue`, `pubSubPublisher`.
5. **Data Flow**: MongoDB `OutboxEvents` → Change Stream / Poll → Atomic claim → Dispatcher → BullMQ / Redis Pub/Sub → `markPublished` (or `markFailedAttempt`).
6. **Database Interactions**: `findOneAndUpdate` claims, `updateOne` lease-checked completion/failure updates. Published records are auto-deleted after 7 days by MongoDB TTL index on `publishedAt`.
7. **Error Handling**: Invalid payloads or unknown event types throw `NonRetryableOutboxEventError` and transition immediately to terminal `"failed"`. Change stream errors log warnings and leave polling active.
8. **Retry & Recovery**: Retryable failures reschedule `nextAttemptAt` with exponential backoff `min(60_000, 2000 * 2^(attemptCount - 1))` up to `maxAttempts` (`10`). Crashed relays release ownership automatically once `leaseExpiresAt <= now`. Graceful shutdown stops timer, closes Change Stream, awaits active sweep and in-flight tasks before closing queues, Pub/Sub, and MongoDB.

---

### 3.4 BullMQ Queues & Worker Runtime (`worker.ts`)

1. **Responsibility**: Manages Redis-backed job queues (`research-workflow`, `session-naming`) and runs concurrent background workers with cooperative stop subscription.
2. **Input / Output**:
   - `research-workflow` payload: `{ executionId, phase: "plan" | "replan" | "execute", retryCount }`.
   - `session-naming` payload: `{ sessionId, userId }`.
3. **Internal Processing**:
   - `queueConnection` parses `REDIS_URI` (supporting `rediss://` TLS) or falls back to `REDIS_HOST`/`REDIS_PORT` (default `6385`), with `maxRetriesPerRequest: null` and `enableReadyCheck: false`.
   - `research-workflow`: deterministic `jobId = research-${executionId}-${phase}-${retryCount}`, `attempts: 4`, exponential backoff `5000` ms, `removeOnComplete: { age: 86400, count: 1000 }`, `removeOnFail: { age: 604800, count: 1000 }`.
   - `session-naming`: deterministic `jobId = session-name-${sessionId}`, `attempts: 3`, exponential backoff `2000` ms; retries existing `failed` job, skips in-flight jobs, removes stale completed jobs before re-adding.
   - `worker.ts` runs both queues with `concurrency: 5` and computes `queueWaitMs` separately from execution time.
   - Subscribes to Redis channel `execution-stop-signals` and triggers `executionAbortRegistry.abort(executionId)`.
4. **Dependencies**: `queueConnection`, `BullMqWorkerRunnerAdapter`, `connectDatabase`, `objectStorageProvider`, `pubSubPublisher`, `RedisPubSubSubscriberAdapter`, `executionAbortRegistry`.
5. **Data Flow**: Redis queue → `BullMqWorkerRunnerAdapter` → `JobContext<TPayload>` → Processor function → ack or retry / `UnrecoverableError`.
6. **Database Interactions**: Delegates to worker processors.
7. **Error Handling**: `NonRetryableJobError` is converted to BullMQ `UnrecoverableError` to prevent pointless retries.
8. **Retry & Recovery**: Graceful shutdown on `SIGINT`/`SIGTERM`/fatal errors closes workers, stop subscriber, Pub/Sub publisher, and MongoDB.

---

### 3.5 Research Workflow Worker (`research-workflow.worker.ts`)

1. **Responsibility**: Loads execution & session state, defers large-document downloads, registers cooperative `AbortController`, invokes `researchQueryService.processResearchQuery(..., { executeInWorker: true })`, classifies errors as retryable vs terminal, and publishes `researchFailed` atomically on terminal failure.
2. **Input / Output**: `JobContext<ResearchWorkflowJobData>` → `Promise<void>` (persisted side effects in MongoDB/MinIO/Qdrant/Redis Pub/Sub).
3. **Internal Processing**:
   - Skips completed/stopped executions and executions where Redis stop key is set.
   - Validates `execution.input.phase === job.payload.phase` (`409` on mismatch).
   - Skips `plan`/`replan` if session is already `awaiting_plan_approval`.
   - For small documents (`< 0.5 MB`), downloads buffer from MinIO; for large documents (`>= 0.5 MB`), passes empty placeholder buffer so `extractDocumentNode` downloads lazily only if chunks aren't already split in `ChunkStorage`.
   - Wraps execution in `measurePerformance("ResearchWorkflow", executionId, ..., { queueWaitMs })` and `runWithExecutionAbort(abortController.signal, ...)`.
4. **Dependencies**: `researchSessionRepo`, `researchExecutionRepo`, `chunkStorageRepo`, `outboxEventRepo`, `runInTransaction`, `executionStopSignal`, `fileService`, `researchQueryService`, `executionAbortRegistry`, `performance-monitor`.
5. **Data Flow**: BullMQ job → MongoDB execution lookup → optional MinIO fetch → `ResearchQueryWorkerService` (Condition 1–6d) → `ResearchGraphWorkflow` → Plan/Result persistence.
6. **Database Interactions**: Updates `ResearchExecutions.status` (`processing` / `pending` / `failed`), `researchsessions.status`, and inserts `researchFailed` outbox event on terminal failure.
7. **Error Handling**: Retryable status codes: `undefined`, `408`, `409`, `429`, `>= 500`. Non-retryable errors (`NonRetryableJobError`, `4xx` except 408/409/429) fail immediately. Stopped executions throw `NonRetryableJobError` without marking failed.
8. **Retry & Recovery**: Transient failures set execution back to `"pending"` (without emitting `researchFailed`) and re-throw for BullMQ exponential backoff retry. Terminal failures atomically update execution + session + `researchFailed` outbox event. Always logs `logExecutionSummary(executionId)` in `finally`.

---

### 3.6 Research Graph (`ResearchGraphWorkflow`)

1. **Responsibility**: Compiles and executes the LangGraph `StateGraph(ResearchState)` orchestrating ingestion, retrieval, planning, replanning, wave-based parallel DAG step execution, and final answer synthesis.
2. **Input / Output**: `Partial<ResearchStateType>` → `ResearchStateType`.
3. **Internal Processing**:
   - **No LangGraph checkpointer** is attached (`workflow.compile()` has no arguments). Instead, `runTrackedNode()` provides custom MongoDB event-level leasing (`claimEvent`, 30 s heartbeat, 2 min lease expiry, `completeEvent`, `failEvent`) and replays persisted `event.result` if an event is already `"completed"`.
   - `routeEntry(state)`:
     - `edit_requested`: if `ingest` and no `retrievedChunks`, runs `ingestionNode` (if not completed) or `retrievalNode`; else `replanNode`.
     - `approved`: if `ingest` and ingestion not completed → `ingestionNode`; if no `retrievedChunks` → `retrievalNode`; else `executeConcurrentResearchStepsNode`.
     - `awaiting_approval`: if `ingest` and ingestion not completed → `ingestionNode`; if no `retrievedChunks` → `retrievalNode`; else `plannerNode`.
   - `executeConcurrentResearchStepsNode`:
     - Calls `ensureSteps()`, restores previously completed steps via `restoreResearchPlanSteps()`.
     - Loops in dependency waves: finds pending steps whose `dependsOn` IDs are all completed (with stall fallback if a circular/invalid dependency exists).
     - Runs ready tasks in parallel via `executeTasksWithConcurrency()` with per-step atomic leasing (`claimStep`, 30 s heartbeat, 2 min lease).
     - Only independent tasks (`dependsOn.length === 0`) invoke `webSearch.search(query, { maxResults: 3 })`.
     - Deduplicates `searchResults` by URL (fallback title).
   - `generateAnswerNode`: verifies every step is `"completed"` with non-empty `result`, dispatches mode-specific prompt (`none` / `direct` / `ingest`) via `buildPromptForState()`, calls Gemini (`maxOutputTokens: 16384`, `thinkingLevel: "MEDIUM"`), appends turn to `conversationHistory`.
4. **Dependencies**: `ResearchGraphNodesPort`, `ResearchGraphExecutionRepo`, `LlmPort`, `VectorStorePort`, `WebSearchPort`, `ResearchProgressNotifierPort`, `execution-abort`.
5. **Data Flow**: Condition handler → `ResearchGraphWorkflow.run()` → `StateGraph` nodes → `ResearchQueryFormatService` → `ResearchQueryPlanService` or `ResearchQueryResultService`.
6. **Database Interactions**: Reads/writes `ResearchExecutions.events[]` and `events[].steps[]`.
7. **Error Handling**: `plannerNode` falls back to a 4-step `createFallbackPlan()`; `replanNode` falls back to resetting the existing plan to `pending`; `executeSingleTask` retries once with a simpler prompt if LLM returns empty text. Stops propagate as `ExecutionStoppedError`.
8. **Retry & Recovery**: Completed nodes return cached `event.result` from MongoDB; completed research steps inside `executeConcurrentResearchStepsNode` restore `result`, `outputSnippet`, and `searchResults` without re-running Tavily or Gemini.

---

### 3.7 Document Ingestion Graph (`IngestionGraphWorkflow`)

1. **Responsibility**: Four-node crash-resilient RAG ingestion pipeline for files or pasted text `>= 0.5 MB` (524,288 bytes).
2. **Input / Output**: `Partial<IngestionGraphStateType>` → `IngestionGraphStateType` (with `ingestionStatus: "completed"`, chunk counts).
3. **Internal Processing**:
   - Sequential graph: `extractDocument → splitIntoChunks → processEmbeddings → storeInQdrant`.
   - `extractDocument`: checks `ChunkStorage` count first (`hasSplitCompleted`). Skips if chunks exist; re-extracts in memory if `extractDocument` finished before a crash without splitting yet (extracted text is intentionally not stored in MongoDB). Pulls buffer from MinIO if `rawDocument.buffer` is empty. Uses `pdf-parse` (page-by-page), `mammoth.extractRawText` (`.docx`/`.doc`), or UTF-8 decode.
   - `splitIntoChunks`: splits uploaded docs (`splitDocuments`) and pasted text (`splitText`) using `RecursiveCharacterTextSplitter` (`chunkSize: 4000`, `chunkOverlap: 200`). Builds deterministic `chunkId = ${documentId}:${documentVersion}:${chunkIndex}`. Inserts all chunks in slices of `500` **and** marks `splitIntoChunks` completed in a single MongoDB transaction.
   - `processEmbeddings`: claims pending/expired-lease chunks in batches (`INGESTION_EMBEDDING_BATCH_SIZE`, default `10`, lease `INGESTION_CHUNK_LEASE_MS`, default `120_000` ms). Calls `embeddingService.embedBatch()`. Saves embeddings + marks `embeddingStatus: "completed"` via ordered `bulkWrite`. Releases leases on error.
   - `storeVectors` (step ID `storeInQdrant`): claims embedded chunks in batches (`INGESTION_QDRANT_BATCH_SIZE`, default `100`). Generates deterministic UUID-v5-shaped point ID from `${ingestionId}:${chunkId}`. Upserts to Qdrant (`wait: true`), then marks `storageStatus: "completed"`. Verifies zero incomplete embeddings and zero incomplete storage before completion.
4. **Dependencies**: `chunkStorageRepo`, `executionRepo`, `fileService`, `documentLoader`, `textSplitter`, `embeddingService`, `vectorStore`, `runTransaction`, `progressNotifier`.
5. **Data Flow**: MinIO buffer + pasted text → `TextDocument[]` → `ChunkStorage` (MongoDB) → Gemini embeddings stored back in `ChunkStorage` → Qdrant points.
6. **Database Interactions**: `ChunkStorage` (transactional insert, atomic batch lease claim, bulkWrite embeddings, status update), `ResearchExecutions` (`ingestionNode` sub-steps).
7. **Error Handling**: Releases chunk leases on failure so retries don't wait for lease expiration. Throws `409` if another worker holds an active lease. Verifies vector length matches batch length and all values are finite numbers.
8. **Retry & Recovery**: Safe to crash at any node or mid-batch — already-split chunks skip extraction/splitting, already-embedded chunks skip Gemini embedding calls, and deterministic point IDs make Qdrant upserts idempotent.

---

### 3.8 Vector Store & Retrieval (`QdrantVectorStoreAdapter`, `retrievalNode`)

1. **Responsibility**: Manages Qdrant collection creation (cosine distance, vector size derived from `EmbeddingPort.dimensions`, default `3072`), idempotent point upserts, similarity search, and document deletion.
2. **Input / Output**:
   - Upsert: `VectorDocumentRecord[]` → Qdrant points with full payload (`documentId`, `ingestionId`, `chunkId`, `chunkIndex`, `documentVersion`, `text`, metadata, `createdAt`).
   - Search: `query` string (or fallback `document.content.slice(0, 500)` or overview prompt), `topK = 8`, optional `{ documentId }` filter → `TextDocument<ChunkMetadata>[]` formatted as `[Evidence #N, Page X, Source: ...]:\n...`.
3. **Internal Processing**: Lazily verifies/creates collection on first use (`collectionExists`, `getCollection`, `recreateCollection` if vectors config empty). Uses `client.query(..., { with_payload: true })`.
4. **Dependencies**: `QdrantClient`, `EmbeddingPort`.
5. **Data Flow**: `retrievalNode` → `embedQuery()` → Qdrant cosine search → formatted evidence strings → LangGraph `state.retrievedChunks`.
6. **Database Interactions**: Qdrant only.
7. **Error Handling**: Wraps failures via `logWorkflowError` / `WorkflowError`. Note: `findByDocumentId` scrolls up to `limit: 1000`.
8. **Retry & Recovery**: Relies on deterministic point IDs (`buildDeterministicPointId`) and BullMQ/workflow retries. Note: `deleteByDocumentId` exists on the adapter but is not currently invoked during session deletion.

---

### 3.9 Object Storage & Deduplication (`FileService`, `MinioObjectStorageAdapter`)

1. **Responsibility**: Validates uploading user, computes SHA-256 content hash, deduplicates per user (exact object key OR hash prefix match), uploads binary content with encoded `x-amz-meta-*` headers, retrieves buffers, and deletes objects.
2. **Object Key Format**: `${userId}/${sha256}_${sanitizedOriginalName}` (non-`[a-zA-Z0-9._-]` replaced with `_`).
3. **Bucket Init**: `initializeMinio()` checks `bucketExists` and creates bucket (`"us-east-1"`) if missing. Logs errors without throwing on boot failure.
4. **Dependencies**: `UserRepository`, `ObjectStoragePort` (`MinioObjectStorageAdapter`).
5. **Data Flow**: Multer memory buffer → SHA-256 → `exists` / `findFirstByPrefix` → `putObject` → `{ objectName, fileHash, isDuplicate, skipped }`.
6. **Limitation**: Files in MinIO are **not** deleted when a research session is deleted.

---

### 3.10 Session Naming Pipeline (`ResearchSessionNameService`, `session-naming.worker.ts`)

1. **Responsibility**: Asynchronously generates concise 4–8 word titles (max 80 chars) for new research sessions.
2. **Trigger**: Either automatically via `researchSessionCreated` outbox event created in the same transaction as a new session, or manually via `POST /api/research-session-name` (`sessionNamingRequested` outbox event).
3. **Guards**:
   - `enqueueName()` skips re-queueing if `generatedName` already exists or if `generatedNameStatus === "processing"` with an active broker job `< 3 minutes` old (`STALE_PROCESSING_MS`).
   - `saveGeneratedName()` uses a conditional MongoDB update (`generatedNameStatus: { $in: ["pending", "processing"] }, generatedName: null`) so concurrent workers cannot overwrite or race, and inserts `sessionNamed` outbox event in the same transaction.
4. **LLM Call**: Uses `task: "session_naming"` (`gemini-4-hydrogen` default, `temperature: 0.2`, `maxOutputTokens: 64`, `thinkingLevel: "LOW"`), wrapped in `measurePerformance("SessionNamingLLM", ...)`.
5. **Error Handling**: Retryable errors reset status to `"pending"`; terminal failures atomically set `generatedNameStatus: "failed"` + `generatedNameError` and emit `sessionNamingFailed` outbox event.

---

### 3.11 Real-Time SSE & Redis Pub/Sub (`SseHubService`, `RedisProgressNotifierAdapter`)

1. **Responsibility**: Delivers both ephemeral high-frequency LangGraph progress ticks and durable lifecycle events to authenticated user browser tabs across horizontally scaled API replicas.
2. **Channels**:
   - User-scoped Pub/Sub channel: `user-events:${userId}`.
   - Two publishers:
     1. **Durable lifecycle events** (`planGenerated`, `replanGenerated`, `planApproved`, `researchCompleted`, `researchFailed`, `researchStopped`, `sessionNamed`, `sessionNamingFailed`) — published by `OutboxRelayService` via `RedisPubSubPublisherAdapter` (errors propagate so outbox retries).
     2. **Live progress events** (18 ephemeral event types like `documentExtracting`, `embeddingChunks`, `webSearching`, `answerGenerating`) — published directly by workers/LangGraph nodes via `RedisProgressNotifierAdapter` (errors logged & swallowed so transient Redis blips never fail research).
3. **Multi-Instance Fan-Out**: Each API replica holds **one** shared Redis Pub/Sub subscriber (`RedisPubSubSubscriberAdapter`). `SseHubService` subscribes to `user-events:${userId}` only when the first tab connects on that replica and unsubscribes when the last tab closes (serialized per user via `subscriptionChains`). Reconnects trigger `resyncSubscriptions()`.
4. **Ownership Guard**: `EventsController` derives `userId` strictly from verified cookie session (`req.userId`), never query params; `SseHubService` verifies `envelope.userId === channelUserId` before writing to any socket.
5. **Heartbeat & Timeouts**: Sends `: heartbeat\n\n` comment frames every `SSE_HEARTBEAT_INTERVAL_MS` (default `25_000` ms). Sets `req.setTimeout(0)`, `res.setTimeout(0)`, `X-Accel-Buffering: no`.

---

### 3.12 Cooperative Stop & Resume (`ResearchExecutionService`, `execution-abort.ts`)

1. **Stop Flow (`POST /api/research-executions/:executionId/stop`)**:
   - Verifies execution ownership and status in `["pending", "processing"]` (idempotent if already `"stopped"`).
   - Atomically in MongoDB transaction: sets execution `status: "stopped"`, resets any `"processing"` events/steps back to `"pending"` with cleared leases, updates session to `"stopped"` (if this is the latest execution), and inserts `researchStopped` outbox event.
   - Sets Redis key `execution:stopped:${executionId}` (`EX 3600`) and publishes `executionId` on `execution-stop-signals` channel.
   - Attempts to remove queued (non-active) BullMQ job.
   - Workers receive the Pub/Sub message → `executionAbortRegistry.abort(executionId)` aborts the `AbortController` bound via `AsyncLocalStorage`, immediately cancelling combined fetch timeout signals in Gemini LLM calls, racing Tavily promises, and breaking DAG wave loops with `ExecutionStoppedError` (HTTP `499`, mapped to `NonRetryableJobError`).
2. **Resume Flow (`POST /api/research-executions/:executionId/resume`)**:
   - Only allowed if `status === "stopped"` AND it is the latest execution in the session (`409` otherwise).
   - Clears Redis stop key, atomically increments `retryCount`, sets execution back to `"pending"`, updates session status to `"executing"`/`"planning"`, and inserts `researchRequested` outbox event.
   - Resumes cleanly from previously completed events/steps/chunks persisted in MongoDB.

---

### 3.13 Authentication & Session Store (`authMiddleware`, `RedisTokenStoreAdapter`, `JwtTokenSignerAdapter`)

1. **Token Lifecycle**:
   - Access token JWT: `30m` expiry (`JWT_ACCESS_SECRET`), cookie `accessToken` (`httpOnly`, `sameSite: "lax"`, `secure` in production, `path: "/"`).
   - Refresh token JWT: `7d` expiry (`JWT_REFRESH_SECRET`), cookie `refreshToken`, stored in Redis at `refresh:${userId}` (`EX 604800`).
2. **Verification (`authMiddleware`)**: Requires **both** `accessToken` and `refreshToken` cookies; verifies JWT signature/expiry; checks Redis `blacklist:${accessToken}` AND exact equality `storedRefreshToken === refreshToken`; loads user from MongoDB.
3. **Refresh (`POST /auth/refresh`)**: Validates refresh cookie JWT and exact match against Redis, rotates both access & refresh tokens, overwrites Redis `refresh:${userId}`.
4. **Logout (`POST /auth/logout`)**: Deletes `refresh:${userId}` from Redis and clears both cookies. Note: does not write the access token to `blacklist:<accessToken>`, though missing `refresh:${userId}` immediately blocks `authMiddleware`.
5. **Google OAuth 2.0**: Passport strategy (`session: false`), resolves user by provider ID, or links Google provider to existing email account, or creates verified user (`emailVerified: true`). Redirects to `FRONTEND_URL`.
6. **Credentials Registration & Login**: `POST /auth/register` validates `username` (3–20 chars) and `email`, generates 6-digit OTP (`Math.random()`), 15-min expiry, and sends via Novu. `POST /auth/login` validates `email` only and issues cookies without password verification or checking `emailVerified` (see Security section in README).

---

### 3.14 Frontend Workspace (`ResearchWorkspace` & Custom Hooks)

- **`useResearchEvents`**: Maintains one `EventSource("/api/events/stream", { withCredentials: true })` per logged-in user. Deduplicates event IDs via `BoundedEventIdCache(500)`. On error, calls `refreshAuthSession()` (handles expired 30-min `accessToken`) and reconnects with exponential backoff (`1s` to `30s`).
- **`useResearchExecution`**: Zero-polling execution tracking — performs one authoritative `GET /api/research-executions/:id`, registers a promise waiter resolved/rejected by SSE events (`planGenerated`, `replanGenerated`, `researchCompleted`, `researchFailed`, `researchStopped`), and reconciles active waiters on reconnect.
- **`useResearchConversation`**: Synchronous double-click ref guard (`isSubmittingRef`), signature-scoped `Idempotency-Key` reuse across retries, optimistic plan approval UI with rollback on `4xx` failure.
- **`useResearchSessions`**: Loads sidebar sessions (`limit: 50`), updates titles/status live on `sessionNamed` / `sessionNamingFailed` SSE events, falls back to `POST /api/research-session-name` if status is `not_requested`, supports inline rename and confirmation-dialog delete.
- **`citation-utils.ts` + `conversation-feed.tsx`**: Parses `[Web Source #N]`, `[Evidence #N, Page X]`, `[Document: file, Page X]`, and `[Pasted Text]` tokens outside code blocks into clickable icon pills opening a slide-over `SourcesSheet` drawer. Renders GFM Markdown tables, highlighted code blocks with copy button, and site favicons via Google S2 (`https://www.google.com/s2/favicons`).

---

## 4. End-to-End Request-to-Result Execution Trace

1. User submits a query (+ optional file) in `ResearchQueryBar` → `useResearchConversation.handleSubmit()` generates `Idempotency-Key` and calls `POST /api/research-query`.
2. Nginx terminates TLS, applies edge rate limit (`30r/s`, burst `50`), and proxies via `least_conn` to one of `backend1`/`backend2`/`backend3`.
3. `authMiddleware` verifies cookies + Redis token state; `documentUpload` buffers up to `10 MB - 1 byte` in memory; `ResearchQueryController` validates with Zod and computes SHA-256 `requestHash`.
4. `ResearchQueryService` checks idempotency fast-path, uploads file to MinIO (deduplicated per user via SHA-256), and inside one MongoDB replica-set transaction persists `ResearchSession`, `ResearchMessage` (user), `ResearchExecution` (`phase: "plan"`), `IdempotencyRequest`, `researchRequested` outbox event, and (if new session) `researchSessionCreated` outbox event.
5. API returns `202 Accepted` with `{ sessionId, executionId, requestId }`. Frontend registers waiter via `useResearchExecution`.
6. `relay.js` receives MongoDB Change Stream insert notification (or 2 s poll), atomically claims `OutboxEvents` docs, and enqueues BullMQ jobs (`research-workflow` and `session-naming`).
7. `worker.js` dequeues `research-workflow` (`phase: "plan"`), calls `researchQueryWorkerService` → Condition 1–6d handler → `ResearchGraphWorkflow`.
   - If input `>= 0.5 MB`: runs `IngestionGraphWorkflow` (`extractDocument → splitIntoChunks → processEmbeddings → storeInQdrant`), then `retrievalNode` (Top-8 cosine search).
   - Runs `plannerNode` → structured 3–6 task DAG via Gemini.
8. `ResearchQueryPlanService.persistPlanVersion()` atomically saves `ResearchPlanVersion` (`pending_approval`), assistant message, execution link, session status `awaiting_plan_approval`, and `planGenerated` outbox event.
9. `relay.js` dispatches `planGenerated` → Redis Pub/Sub `user-events:<userId>` → API replica's `SseHubService` → browser `EventSource`.
10. Frontend fetches `GET /api/research-sessions/:sessionId` and renders `ResearchPlanCard` with **Approve & Execute** and **Edit Plan**.
11. *(Optional)* User clicks **Edit Plan** → `action: "edit_plan"` creates a new execution (`phase: "replan"`), reuses persisted document metadata & retrieved chunks, runs `replanNode`, supersedes old plan, emits `replanGenerated`.
12. User clicks **Approve & Execute** → `action: "approve_plan"` atomically marks plan `approved`, session `executing`, emits `planApproved` and `researchRequested` (`phase: "execute"`).
13. Worker runs `executeConcurrentResearchStepsNode` (parallel waves for independent steps using Tavily + Gemini; dependent steps synthesize prerequisites + doc context without web search) → `generateAnswerNode` (Gemini synthesis).
14. `ResearchQueryResultService.persistAssistantResponse()` atomically inserts assistant `ResearchMessage` with `sources`, updates session & execution to `"completed"`, and inserts `researchCompleted` outbox event.
15. `relay.js` → Redis Pub/Sub → SSE → Frontend fetches updated session and renders Markdown answer, citations, and `SourcesSheet`.
