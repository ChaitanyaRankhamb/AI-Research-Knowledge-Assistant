# API Reference

> Complete HTTP and Server-Sent Events (SSE) reference verified directly against route, controller, validation, and service implementations in `backend/src/`.
> Return to [README.md](../README.md).

---

## General Conventions

- **Base URL (via Nginx Docker stack)**: `https://localhost`
- **Base URL (direct backend dev server)**: `http://localhost:8000`
- **Authentication**: HTTP-only cookies `accessToken` (30 min) and `refreshToken` (7 days). Both cookies must be present and valid on protected routes, and `refreshToken` must match `refresh:<userId>` in Redis. Clients must send credentials (`credentials: "include"`).
- **Standard Envelope** (`backend/src/utils/api-response.ts`, used by `/api/*` research endpoints):
  - Success: `{ "success": true, "message": "...", "data": { ... } }`
  - Failure: `{ "success": false, "message": "...", "errors": ... }`
  - *(Note: `/auth/*`, `/verify/*`, and `/check-username` return `{ success, message, data? }` directly from controllers rather than calling `successResponse`/`failureResponse`.)*
- **Edge Rate Limiting (Nginx)**: `30r/s` per IP with `burst=50 nodelay` (returns `429` when exceeded).

---

## Endpoint Summary

| Method | Endpoint | Auth | Purpose | Success Status |
|---|---|---|---|---|
| `GET` | `/` | Public | Backend health check | `200` |
| `POST` | `/auth/register` | Public | Register account & send 6-digit email OTP | `201` |
| `POST` | `/auth/login` | Public | Passwordless email login (sets auth cookies) | `200` |
| `POST` | `/auth/refresh` | Refresh Cookie | Rotate access & refresh token cookies | `200` |
| `GET` | `/auth/google` | Public | Redirect to Google OAuth 2.0 consent screen | `302` |
| `GET` | `/auth/google/callback` | OAuth Callback | Handle Google OAuth callback, set cookies, redirect | `302` |
| `GET` | `/auth/me` | Required | Get current authenticated user profile | `200` |
| `POST` | `/auth/logout` | Required | Delete refresh token in Redis & clear cookies | `200` |
| `POST` | `/verify` | Public | Verify email with 6-digit OTP code | `200` |
| `POST` | `/verify/resend-verification-code` | Public | Resend 6-digit verification OTP | `200` |
| `GET` | `/check-username` | Public | Check username availability | `200` |
| `GET` | `/api/events/stream` | Required | Open authenticated SSE stream | `200` |
| `POST` | `/api/research-query` | Required | Submit query, edit plan, or approve plan | `202` |
| `POST` | `/api/research-session-name` | Required | Queue AI session title generation | `202` / `200` |
| `GET` | `/api/research-sessions` | Required | List paginated user sessions (optional search) | `200` |
| `GET` | `/api/research-sessions/:sessionId` | Required | Get session detail, messages, and plan versions | `200` |
| `PATCH` | `/api/research-sessions/:sessionId` | Required | Rename a research session (custom title) | `200` |
| `DELETE` | `/api/research-sessions/:sessionId` | Required | Cascade-delete a session and related records | `200` |
| `GET` | `/api/research-executions/:executionId` | Required | Get execution status, events, steps, and `canResume` | `200` |
| `POST` | `/api/research-executions/:executionId/retry` | Required | Retry a failed execution | `202` |
| `POST` | `/api/research-executions/:executionId/stop` | Required | Cooperatively stop a pending/processing execution | `200` |
| `POST` | `/api/research-executions/:executionId/resume` | Required | Resume a stopped latest execution | `202` |

---

## Health Check

### `GET /`
- **Auth**: Public (used by Docker/Dockerfile healthchecks).
- **Response (`200 text/html`)**: `Hello, from AI Research & Knowledge Assistant!`

---

## Authentication & User Routes (`/auth`)

### `POST /auth/register`
- **Request Body (`application/json`)**:
  ```json
  { "username": "alice", "email": "alice@example.com" }
  ```
  - Validation (`registerValidation`): `username` string 3–20 chars trimmed; `email` valid email, lowercased & trimmed.
- **Behavior**: If email exists with `credentials` provider → `400`. If email exists with `google` provider only → links `credentials` provider. Otherwise creates user with 6-digit OTP (`15 min` expiry) and triggers Novu workflow.
- **Response (`201`)**:
  ```json
  { "success": true, "message": "User registered successfully" }
  ```
- **Errors**: `400` validation error / user exists; `409` duplicate key; `500` Novu workflow not configured; `502` Novu send failure; `503` Novu client not configured.

### `POST /auth/login`
- **Request Body (`application/json`)**:
  ```json
  { "email": "alice@example.com" }
  ```
  - Validation (`loginValidation`): `email` valid email, lowercased & trimmed. No password field exists.
- **Response (`200`)**: Sets `accessToken` and `refreshToken` HTTP-only cookies.
  ```json
  {
    "success": true,
    "message": "Logged in successfully",
    "data": { "user": { "id": "...", "email": "alice@example.com", "username": "alice", ... } }
  }
  ```
- **Errors**: `400` invalid email; `401` user not found; `500` Redis failure.
- **Security Note**: Does not verify a password or enforce `emailVerified === true`.

### `POST /auth/refresh`
- **Auth**: Requires `refreshToken` cookie (not full `authMiddleware`).
- **Response (`200`)**: Rotates both cookies and overwrites `refresh:<userId>` in Redis.
  ```json
  { "success": true }
  ```
- **Errors**: `401` missing/invalid/expired/mismatched refresh token (clears cookies).

### `GET /auth/google` & `GET /auth/google/callback`
- **Flow**: Initiates Passport Google OAuth (`scope: ["profile", "email"]`). Callback runs with `session: false`, provisions/links account (`emailVerified: true`), saves refresh token in Redis, sets auth cookies, and redirects (`302`) to `FRONTEND_URL` (default `http://localhost:3000`).
- **Errors**: `400` missing user from Passport; `500` missing email in Google profile.

### `GET /auth/me`
- **Auth**: Required.
- **Response (`200`)**:
  ```json
  {
    "success": true,
    "data": {
      "id": "67...",
      "email": "alice@example.com",
      "username": "alice",
      "avatar": "https://..."
    }
  }
  ```
- **Errors**: `401` `{ "message": "Unauthorized" }`.

### `POST /auth/logout`
- **Auth**: Required.
- **Response (`200`)**: Deletes `refresh:<userId>` from Redis and clears both cookies.
  ```json
  { "success": true, "message": "Logged out successfully" }
  ```

---

## Verification & Username Routes (`/verify`, `/check-username`)

### `POST /verify`
- **Request Body (`application/json`)**:
  ```json
  { "email": "alice@example.com", "code": 123456 }
  ```
  - Validation (`verifyCodeValidation`): `email` valid email; `code` integer between `100000` and `999999`.
- **Response (`200`)**:
  ```json
  { "success": true, "message": "Email verified successfully" }
  ```
- **Errors**: `400` already verified / expired / invalid code / validation; `404` user not found.

### `POST /verify/resend-verification-code`
- **Request Body (`application/json`)**: `{ "email": "alice@example.com" }`
- **Response (`200`)**: `{ "success": true, "message": "A new verification code has been sent to your email" }`
- **Errors**: `400` already verified / validation; `404` user not found; `502`/`503` Novu errors.
- **Known Bug in Code**: `backend/src/validations/resend.validation.ts` calls `resendSchema.parse(email)` (passing a string to an object schema `z.object({ email: ... })`), which will reject string emails with a `400` Zod error unless passed as an object.

### `GET /check-username?username=<value>`
- **Response (`200`)**:
  ```json
  { "success": true, "available": true, "message": "Username is available" }
  ```
- **Errors**: `400` missing or non-string `username` query parameter.

---

## Real-Time Events Route (`/api/events`)

### `GET /api/events/stream`
- **Auth**: Required (cookie-based only; query-string tokens are not accepted).
- **Response Headers**:
  - `Content-Type: text/event-stream; charset=utf-8`
  - `Cache-Control: no-cache, no-transform`
  - `Connection: keep-alive`
  - `X-Accel-Buffering: no`
- **Initial Frame**:
  ```text
  event: connected
  data: {"userId":"67...","connectedAt":"2026-01-01T00:00:00.000Z"}
  ```
- **Heartbeat Frame** (every `25s` by default): `: heartbeat\n\n`
- **Event Envelope Frame**:
  ```text
  id: 550e8400-e29b-41d4-a716-446655440000
  event: planGenerated
  data: {"eventId":"550e8400-...","eventType":"planGenerated","userId":"67...","sessionId":"67...","executionId":"...","occurredAt":"...","metadata":{"phase":"plan","planVersionId":"67...","version":1,"stepCount":4}}
  ```
- **Supported Event Names (26 unique types)**:
  - *Ephemeral live progress (18)*: `requestConsidering`, `requestConsidered`, `planGenerating`, `replanGenerating`, `documentExtracting`, `documentExtracted`, `textSplitting`, `textSplit`, `embeddingChunks`, `chunksEmbedded`, `storingVectors`, `vectorsStored`, `retrievingChunks`, `chunksRetrieved`, `webSearching`, `webSearched`, `answerGenerating`, `answerGenerated`.
  - *Durable outbox lifecycle (8)*: `planGenerated`, `replanGenerated`, `planApproved`, `researchCompleted`, `researchFailed`, `researchStopped`, `sessionNamed`, `sessionNamingFailed`. *(Note: `planGenerated` and `replanGenerated` also appear in the `ResearchProgressEvent` union type, but are emitted via the transactional outbox in the current implementation.)*
- **Errors**: `401` Unauthorized.

---

## Research Query Route (`/api/research-query`)

### `POST /api/research-query`
- **Auth**: Required.
- **Required Header**: `Idempotency-Key: <unique-string>` (UUID generated by frontend).
- **Content Types**:
  - `application/json` (query, pastedText, plan actions)
  - `multipart/form-data` (when attaching a file under field name `"document"`, max 1 file, `< 10 MB`). JSON fields `conversationHistory` and `researchPlan` may be JSON-stringified strings in `FormData`.
- **Request Schema (`UserRequestSchema`)**:
  - `query?: string`
  - `pastedText?: string`
  - `document?: File` (multipart field `"document"`)
  - `sessionId?: string` (required for `edit_plan` and `approve_plan`)
  - `executionId?: string` (optional; ignored and replaced by `requestId` on `edit_plan`)
  - `requestId?: string` (optional; backend defaults to `randomUUID()`)
  - `action?: "generate_plan" | "edit_plan" | "approve_plan"`
  - `planApproved?: boolean` (legacy alias triggering `approve_plan`)
  - `userPlanEdits?: string` (feedback for `edit_plan`)
  - `researchPlan?: ResearchPlanStep[]`
  - `conversationHistory?: { role: "user" | "assistant" | "system", content: string }[]`
- **Example Request (`generate_plan`)**:
  ```json
  {
    "action": "generate_plan",
    "query": "Compare MongoDB transactional outbox vs Kafka Debezium CDC",
    "conversationHistory": []
  }
  ```
- **Example Request (`approve_plan`)**:
  ```json
  {
    "action": "approve_plan",
    "sessionId": "67a1b2c3d4e5f60718293a4b",
    "executionId": "2d3f4a5b-...",
    "researchPlan": [{ "id": "step-1", "title": "...", "dependsOn": [], "status": "pending" }]
  }
  ```
- **Response (`202 Accepted`)**:
  ```json
  {
    "success": true,
    "message": "Research query accepted for background processing.",
    "data": {
      "accepted": true,
      "status": "pending",
      "planApprovalStatus": "awaiting_approval",
      "sessionId": "67a1b2c3d4e5f60718293a4b",
      "executionId": "2d3f4a5b-...",
      "requestId": "2d3f4a5b-..."
    }
  }
  ```
  *(Replaying a completed idempotent request also includes `planVersionId` if set and `answer`.)*
- **Errors**:
  - `400`: Missing `Idempotency-Key`, invalid Zod payload, no input provided, missing `sessionId` on plan action, unexpected multipart field.
  - `401`: Unauthenticated.
  - `404`: Session or linked execution not found (or not owned by user).
  - `409`: `Idempotency-Key` reused with a different payload hash; no pending plan to approve; cross-session `executionId`/`requestId`.
  - `413`: Uploaded document `>= 10 MB`.
  - `500`: MinIO upload failure or internal error (includes `executionId`/`requestId`/`service`/`isRateLimit` metadata in `errors`).

---

## Research Session Routes (`/api/research-sessions`, `/api/research-session-name`)

### `POST /api/research-session-name`
- **Auth**: Required.
- **Request Body**: `{ "sessionId": "67a1b2c3d4e5f60718293a4b" }`
- **Response (`202` queued or `200` already named)**:
  ```json
  { "success": true, "message": "Research session name queued.", "data": { "status": "pending" } }
  ```
  or
  ```json
  { "success": true, "message": "Research session name is already available.", "data": { "status": "completed", "generatedName": "Transactional Outbox vs Debezium CDC" } }
  ```
- **Errors**: `400` invalid session ID; `401` unauthorized; `404` user or session not found.

### `GET /api/research-sessions`
- **Auth**: Required.
- **Query Params**: `page` (int `>= 1`, default `1`), `limit` (int `1–100`, default `50`), `search` (string, max `100`).
- **Response (`200`)**:
  ```json
  {
    "success": true,
    "message": "Research sessions loaded.",
    "data": {
      "sessions": [
        {
          "id": "67...",
          "title": "Compare MongoDB transactional outbox...",
          "displayName": "Transactional Outbox vs Debezium CDC",
          "generatedNameStatus": "completed",
          "generatedNameError": null,
          "status": "completed",
          "messageCount": 3,
          "createdAt": "...",
          "updatedAt": "..."
        }
      ],
      "total": 1,
      "page": 1,
      "limit": 50
    }
  }
  ```

### `GET /api/research-sessions/:sessionId`
- **Auth**: Required (owner only; returns `404` otherwise).
- **Response (`200`)**: Returns `{ session, messages, plans }`. Each message includes `id`, `sequence`, `role`, `content`, `executionId`, `planVersionId`, `sources[]`, `createdAt`. Each plan includes `id`, `version`, `status`, `createdAt`, `approvedAt`, `plan: { title, objective, steps: [{ id, title, description }] }`. *(Note: `dependsOn` is persisted in MongoDB `ResearchPlanVersion` steps, but is omitted in the `getSession` response projection.)*

### `PATCH /api/research-sessions/:sessionId`
- **Auth**: Required (owner only).
- **Request Body**: `{ "title": "My Custom Title" }` (trimmed, 1–80 chars).
- **Response (`200`)**: Updated session summary (sets `customTitle`, which takes precedence in `displayName`).

### `DELETE /api/research-sessions/:sessionId`
- **Auth**: Required (owner only).
- **Response (`200`)**: `{ "success": true, "message": "Research session deleted.", "data": { "id": "67..." } }`
- **Side Effects**: Transactionally deletes messages, plan versions, executions, idempotency records, unpublished outbox events (`pending`/`processing`/`failed`), and the session doc; then best-effort removes queued (non-active) `session-naming` BullMQ job. *(Does not delete MinIO objects, `ChunkStorage` docs, or Qdrant vectors.)*

---

## Research Execution Routes (`/api/research-executions`)

### `GET /api/research-executions/:executionId`
- **Auth**: Required (owner only).
- **Response (`200`)**:
  ```json
  {
    "success": true,
    "message": "Research execution status loaded.",
    "data": {
      "executionId": "...",
      "requestId": "...",
      "sessionId": "67...",
      "status": "processing",
      "canResume": false,
      "retryCount": 0,
      "phase": "execute",
      "sessionStatus": "executing",
      "planApprovalStatus": "approved",
      "error": null,
      "events": [
        {
          "eventId": "executeConcurrentResearchStepsNode",
          "name": "executeConcurrentResearchStepsNode",
          "status": "processing",
          "attemptCount": 1,
          "startedAt": "...",
          "completedAt": null,
          "error": null,
          "steps": [
            { "stepId": "step-1", "title": "...", "status": "completed", "attemptCount": 1, "startedAt": "...", "completedAt": "...", "error": null }
          ]
        }
      ]
    }
  }
  ```

### `POST /api/research-executions/:executionId/retry`
- **Auth**: Required (owner only).
- **Response (`202 Accepted`)**: `{ executionId, requestId, status: "pending" }`
- **Behavior**: Idempotent if already `pending` (re-emits `researchRequested` when appropriate). Only `failed` executions can be retried (`409` otherwise). Atomically increments `retryCount`, resets status to `pending`, updates session status, and inserts `researchRequested` outbox event.

### `POST /api/research-executions/:executionId/stop`
- **Auth**: Required (owner only).
- **Response (`200`)**: `{ executionId, requestId, status: "stopped" }`
- **Behavior**: Idempotent if already `stopped`. Only `pending`/`processing` executions can be stopped (`409` otherwise). Atomically marks stopped, resets `processing` events/steps back to `pending`, emits `researchStopped` outbox event, sets Redis stop key (`EX 3600`), publishes to `execution-stop-signals`, and attempts to remove queued BullMQ job.

### `POST /api/research-executions/:executionId/resume`
- **Auth**: Required (owner only).
- **Response (`202 Accepted`)**: `{ executionId, requestId, status: "pending" }`
- **Behavior**: Idempotent if already `pending`/`processing`. Only allowed when `status === "stopped"` and this is the latest execution in the session (`409` otherwise). Clears Redis stop key, increments `retryCount`, and inserts `researchRequested` outbox event.
