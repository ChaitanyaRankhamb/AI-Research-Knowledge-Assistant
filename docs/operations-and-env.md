# Operations, Deployment & Environment Reference

> Verified against `docker-compose.yml`, `nginx/nginx.conf`, `backend/Dockerfile`, `frontend/Dockerfile`, `backend/package.json`, `frontend/package.json`, and all `process.env.*` references across `backend/src/` and `frontend/src/`.
> Return to [README.md](../README.md).

---

## 1. Environment Variables Inventory

> **Security**: Never commit real API keys, secrets, or passwords. Values below are placeholders only.

### Root `.env` (consumed by Docker Compose interpolation)

| Variable | Required in Compose | Purpose |
|---|---|---|
| `REDIS_PASSWORD` | **Yes** (`:?` enforced) | Redis server password and URI interpolation for backends/worker/relay |
| `MINIO_ACCESS_KEY` | **Yes** (`:?` enforced) | MinIO root user and backend S3 access key |
| `MINIO_SECRET_KEY` | **Yes** (`:?` enforced) | MinIO root password and backend S3 secret key |
| `QDRANT_API_KEY` | **Yes** (`:?` enforced) | Qdrant service API key (`QDRANT__SERVICE__API_KEY`) |

### Backend (`backend/.env` for dev/Docker `env_file`, or `backend/.env.production` when `NODE_ENV=production`)

> **Important Note**: In `app.ts`, `worker.ts`, and `relay.ts`, `dotenv.config()` loads `.env.production` when `NODE_ENV === "production"` and `.env` otherwise. Inside Docker Compose, `env_file: ./backend/.env` injects variables into the container environment directly (dotenv does not overwrite existing environment variables). If running `NODE_ENV=production` outside Docker without injecting env vars, you must provide `backend/.env.production`.

| Variable | Default / Fallback | Required | Purpose |
|---|---|---|---|
| `NODE_ENV` | — | Recommended | Controls dotenv path and `secure` flag on auth cookies (`true` when `production`) |
| `MONGODB_URI` | — | **Yes** | MongoDB replica set URI (transactions & Change Streams require a replica set) |
| `REDIS_URI` | — | **Yes** | Redis URI for token store, Pub/Sub, stop signals, and BullMQ (supports `rediss://`) |
| `REDIS_HOST` | `"localhost"` | Fallback | BullMQ fallback host when `REDIS_URI` is unset |
| `REDIS_PORT` | `6385` | Fallback | BullMQ fallback port when `REDIS_URI` is unset |
| `REDIS_USERNAME` | — | Optional | BullMQ ACL username |
| `REDIS_PASSWORD` | — | Optional | BullMQ password |
| `MINIO_ENDPOINT` | — | **Yes** | MinIO hostname (overridden to `minio` in Compose) |
| `MINIO_PORT` | — | **Yes** | MinIO S3 API port (overridden to `9000` in Compose) |
| `MINIO_USE_SSL` | `false` (`=== "true"`) | Optional | Enable HTTPS for MinIO client |
| `MINIO_ACCESS_KEY` | — | **Yes** | MinIO access key |
| `MINIO_SECRET_KEY` | — | **Yes** | MinIO secret key |
| `MINIO_BUCKET_NAME` | — | **Yes** | Target bucket name (auto-created on boot if absent) |
| `QDRANT_URL` | — | **Yes** | Qdrant HTTP endpoint (overridden to `http://qdrant:6333` in Compose) |
| `QDRANT_API_KEY` | — | **Yes** | Qdrant API key |
| `QDRANT_COLLECTION_NAME` | — | **Yes** | Vector collection name (auto-created with Cosine distance if absent) |
| `GOOGLE_GEMINI_API_KEY` | — | **Yes** | Primary Gemini API key for LLM & embeddings |
| `GOOGLE_API_KEY` / `GEMINI_API_KEY` | — | Fallback | Alternate key names checked by `GeminiEmbeddingAdapter` only |
| `GOOGLE_GEMINI_MODEL` | `"gemini-3.8-flash"` | Optional | Default/fallback Gemini model name |
| `GOOGLE_GEMINI_SESSION_NAMING_MODEL` | `"gemini-4-hydrogen"` | Optional | Task-routed model override for `session_naming` |
| `GOOGLE_GEMINI_PLANNER_MODEL` | `"gemini-helium"` | Optional | Task-routed model override for `planning` |
| `GOOGLE_GEMINI_STEP_MODEL` | `"gemini-4-hydrogen"` | Optional | Task-routed model override for `step_execution` |
| `GOOGLE_GEMINI_FINAL_MODEL` | `"gemini-helium"` | Optional | Task-routed model override for `final_answer` |
| `GOOGLE_GEMINI_USE_DEFAULT_MODEL` | `false` | Optional | When `"true"`, forces all tasks to start on `GOOGLE_GEMINI_MODEL` |
| `GOOGLE_GEMINI_THINKING_LEVEL` | Task default | Optional | Global override: `LOW`, `MEDIUM`, or `HIGH` |
| `GOOGLE_GEMINI_THINKING_BUDGET` | — | Optional | Non-negative integer thinking token budget override |
| `GOOGLE_GEMINI_TIMEOUT_MS` | `60000` | Optional | Per-LLM-call timeout in milliseconds |
| `GOOGLE_GEMINI_EMBEDDING_MODEL_NAME` | `"gemini-embedding-001"` | Optional | Embedding model name (`GOOGLE_GEMINI_EMBEDDING_MODEL` alias supported) |
| `GOOGLE_GEMINI_EMBEDDING_DIMENSIONS` | `3072` | Optional | Vector size used when creating Qdrant collection |
| `TAVILY_API_KEY` | — | Optional | Enables live web search; if omitted, web search logs a warning and returns `[]` |
| `JWT_ACCESS_SECRET` | — | **Yes** | HS256 signing/verification secret for 30 min access tokens |
| `JWT_REFRESH_SECRET` | — | **Yes** | HS256 signing/verification secret for 7 day refresh tokens |
| `GOOGLE_CLIENT_ID` | `""` | For OAuth | Google OAuth 2.0 client ID |
| `GOOGLE_CLIENT_SECRET` | `""` | For OAuth | Google OAuth 2.0 client secret |
| `GOOGLE_CALLBACK_URL` | `""` | For OAuth | OAuth callback URL (overridden to `https://localhost/auth/google/callback` in Compose) |
| `FRONTEND_URL` | `"http://localhost:3000"` | Recommended | Allowed CORS origin & post-OAuth redirect URL (overridden to `https://localhost` in Compose) |
| `NOVU_SECRET_KEY` / `NOVU_API_KEY` | — | For Email OTP | Novu credentials (disabled with warning if omitted) |
| `NOVU_WORKFLOW_ID` | — | For Email OTP | Novu verification email workflow identifier |
| `NOVU_BACKEND_URL` | — | Optional | Custom self-hosted Novu server URL |
| `OUTBOX_POLL_INTERVAL_MS` | `2000` | Optional | Outbox relay polling fallback interval (ms) |
| `OUTBOX_BATCH_SIZE` | `20` | Optional | Max outbox events claimed per batch |
| `SSE_HEARTBEAT_INTERVAL_MS` | `25000` | Optional | Interval for `: heartbeat` SSE comment frames (ms) |
| `INGESTION_EMBEDDING_BATCH_SIZE` | `10` | Optional | Chunks claimed per embedding loop iteration |
| `INGESTION_EMBEDDING_BATCH_DELAY_MS` | `0` | Optional | Optional delay between embedding batches (ms) |
| `INGESTION_QDRANT_BATCH_SIZE` | `100` | Optional | Embedded chunks upserted per Qdrant batch |
| `INGESTION_CHUNK_LEASE_MS` | `120000` | Optional | Per-chunk MongoDB processing lease duration (ms) |

### Frontend (`frontend/.env.local` or Docker build args)

> Next.js inlines `NEXT_PUBLIC_*` variables at **build time** (`frontend/Dockerfile`).

| Variable | Docker Compose Build Arg | Purpose |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `https://localhost` | Base URL for research, sessions, executions, events, verify, username APIs |
| `NEXT_PUBLIC_AUTH_API_URL` | `https://localhost` | Base URL for `/auth/*`, `/api/research-query`, `/api/research-session-name` |
| `NEXT_PUBLIC_BACKEND_URL` | `http://backend1:8000` | Internal backend destination for `next.config.ts` `/api/:path*` rewrite |

---

## 2. `.env.example` Reference Templates

> The repository currently does **not** contain `.env.example` files. Use these templates when setting up a fresh clone.

### Root `.env`
```dotenv
REDIS_PASSWORD=replace-with-strong-redis-password
MINIO_ACCESS_KEY=replace-with-minio-access-key
MINIO_SECRET_KEY=replace-with-strong-minio-secret-key
QDRANT_API_KEY=replace-with-qdrant-api-key
```

### `backend/.env`
```dotenv
# Database & Replica Set (replica set required for transactions & Change Streams)
MONGODB_URI=mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/test?replicaSet=rs0

# Redis (BullMQ, tokens, Pub/Sub, stop signals)
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=replace-with-strong-redis-password
REDIS_URI=redis://default:replace-with-strong-redis-password@127.0.0.1:6379

# MinIO Object Storage (Docker host port is 9002 for S3 API)
MINIO_ENDPOINT=127.0.0.1
MINIO_PORT=9002
MINIO_USE_SSL=false
MINIO_ACCESS_KEY=replace-with-minio-access-key
MINIO_SECRET_KEY=replace-with-strong-minio-secret-key
MINIO_BUCKET_NAME=ai-research-documents

# Qdrant Vector Database
QDRANT_URL=http://127.0.0.1:6333
QDRANT_API_KEY=replace-with-qdrant-api-key
QDRANT_COLLECTION_NAME=research_documents

# Google Gemini (LLM & Embeddings)
GOOGLE_GEMINI_API_KEY=replace-with-gemini-api-key
GOOGLE_GEMINI_MODEL=gemini-3.8-flash
GOOGLE_GEMINI_EMBEDDING_MODEL_NAME=gemini-embedding-001
# Optional stage routing & tuning:
# GOOGLE_GEMINI_PLANNER_MODEL=gemini-helium
# GOOGLE_GEMINI_STEP_MODEL=gemini-4-hydrogen
# GOOGLE_GEMINI_FINAL_MODEL=gemini-helium
# GOOGLE_GEMINI_SESSION_NAMING_MODEL=gemini-4-hydrogen
# GOOGLE_GEMINI_USE_DEFAULT_MODEL=false
# GOOGLE_GEMINI_THINKING_LEVEL=LOW
# GOOGLE_GEMINI_TIMEOUT_MS=60000
# GOOGLE_GEMINI_EMBEDDING_DIMENSIONS=3072

# Tavily Web Search (optional; returns [] when unset)
TAVILY_API_KEY=replace-with-tavily-api-key

# JWT Secrets
JWT_ACCESS_SECRET=replace-with-long-random-access-secret
JWT_REFRESH_SECRET=replace-with-long-random-refresh-secret

# Google OAuth 2.0 (optional)
GOOGLE_CLIENT_ID=replace-with-google-client-id
GOOGLE_CLIENT_SECRET=replace-with-google-client-secret
GOOGLE_CALLBACK_URL=http://localhost:8000/auth/google/callback

# Novu Email OTP (optional)
NOVU_API_KEY=replace-with-novu-api-key
NOVU_WORKFLOW_ID=replace-with-novu-workflow-id

# App URLs
FRONTEND_URL=http://localhost:3000

# Optional Worker / Relay / SSE Tuning
# OUTBOX_POLL_INTERVAL_MS=2000
# OUTBOX_BATCH_SIZE=20
# SSE_HEARTBEAT_INTERVAL_MS=25000
# INGESTION_EMBEDDING_BATCH_SIZE=10
# INGESTION_EMBEDDING_BATCH_DELAY_MS=0
# INGESTION_QDRANT_BATCH_SIZE=100
# INGESTION_CHUNK_LEASE_MS=120000
```

### `frontend/.env.local` (local non-Docker dev)
```dotenv
NEXT_PUBLIC_API_URL=http://localhost:8000
NEXT_PUBLIC_AUTH_API_URL=http://localhost:8000
NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
```

---

## 3. Docker Compose Service Topology & Ports

| Service | Image / Build | Container Name | Host Port Binding | Internal Port | Volume | Network | Healthcheck |
|---|---|---|---|---|---|---|---|
| `redis` | `redis/redis-stack:latest` | `ai-research-redis` | `127.0.0.1:6379` | `6379` | `redis_data_ai_research` | `default` | `redis-cli -a ... ping` (10s) |
| `minio` | `minio/minio:latest` | `ai-research-minio` | `127.0.0.1:9002` (API), `9003` (Console) | `9000`, `9001` | `minio_data_ai_research` | `default` | `curl -f http://localhost:9000/minio/health/live` (10s) |
| `qdrant` | `qdrant/qdrant:latest` | `ai-research-qdrant` | `127.0.0.1:6333` (HTTP), `6334` (gRPC) | `6333`, `6334` | `qdrant_data` | `default` | TCP check `/dev/tcp/127.0.0.1/6333` (10s) |
| `mongo1` | `mongo:7.0` | `ai-research-mongo1` | `127.0.0.1:27017` | `27017` | `mongo1_data` | `mongo-replica-net`, `default` | `mongosh ping` (10s) |
| `mongo2` | `mongo:7.0` | `ai-research-mongo2` | `127.0.0.1:27018` | `27017` | `mongo2_data` | `mongo-replica-net`, `default` | `mongosh ping` (10s) |
| `mongo3` | `mongo:7.0` | `ai-research-mongo3` | `127.0.0.1:27019` | `27017` | `mongo3_data` | `mongo-replica-net`, `default` | `mongosh ping` (10s) |
| `mongo-init` | `mongo:7.0` | `ai-research-mongo-init` | — | — | — | `mongo-replica-net` | One-shot `rs.initiate(...)` (`restart: "no"`) |
| `backend1` | `./backend/Dockerfile` | `ai-research-backend-1` | *(expose only)* | `8000` | — | `default` | Node `http.get('http://localhost:8000/')` (15s) |
| `backend2` | `./backend/Dockerfile` | `ai-research-backend-2` | *(expose only)* | `8000` | — | `default` | Node `http.get('http://localhost:8000/')` (15s) |
| `backend3` | `./backend/Dockerfile` | `ai-research-backend-3` | *(expose only)* | `8000` | — | `default` | Node `http.get('http://localhost:8000/')` (15s) |
| `worker` | `./backend/Dockerfile` (`dist/worker.js`) | `ai-research-worker` | *(none)* | — | — | `default` | **Inherited from Dockerfile (checks port 8000 — see note below)** |
| `relay` | `./backend/Dockerfile` (`dist/relay.js`) | `ai-research-relay` | *(none)* | — | — | `default` | **Inherited from Dockerfile (checks port 8000 — see note below)** |
| `frontend` | `./frontend/Dockerfile` | `ai-research-frontend` | *(expose only)* | `3000` | — | `default` | Node `fetch('http://127.0.0.1:3000/')` (15s) |
| `nginx` | `nginx:1.31.6-alpine-slim` | `ai-research-nginx` | `80`, `443` | `80`, `443` | `nginx_cache`, ro config & SSL certs | `default` | `nginx -t` (10s) |

> **Operational Observation**: `backend/Dockerfile` defines a `HEALTHCHECK` that probes `http://localhost:8000/`. Because `worker` and `relay` reuse the same image without overriding `healthcheck: { disable: true }` or supplying a worker/relay-specific check, Docker marks `ai-research-worker` and `ai-research-relay` as `unhealthy` even when functioning normally. Also, `nginx/ssl/` contains local TLS certificate/key files (`localhost.crt`, `localhost.key`, `rootCA.crt`, `rootCA.key`) — these should never be used in production and `rootCA.key` / `localhost.key` should not be committed to public repositories.
>
> **Nginx Config Observation**: `nginx/nginx.conf` uses `least_conn` across `backend1`–`backend3`, disables buffering/caching/gzip on `/api/events/stream` (`3600s` timeouts), sets `client_max_body_size 30M`, and enables `global_edge_limit` (`30r/s`, `burst=50 nodelay`). It declares a `proxy_cache_path` named `wsms_cache` that is not currently referenced by any `location` block.

---

## 4. Verification of Package Scripts

### `backend/package.json`
| Script | Command | Notes |
|---|---|---|
| `npm run dev` | `nodemon` + `node --import tsx src/app.ts` | Starts API server on port `8000` |
| `npm run dev:worker` | `nodemon` + `node --import tsx src/worker.ts` | Starts BullMQ workers (`concurrency: 5` each) |
| `npm run dev:relay` | `nodemon` + `node --import tsx src/relay.ts` | Starts Outbox Relay (Change Stream + poll) |
| `npm run build` | `esbuild` bundling `src/app.ts`, `src/worker.ts`, `src/relay.ts` → `dist/` | ESM format, external packages |
| `npm test` | `node --import tsx --test src/__tests__/*.test.ts` | Runs Node built-in test runner across 28 test files |
| `npm run lint` | `eslint src/` | Note: `eslint` is not listed in `backend/package.json` `devDependencies` (not verified if globally installed) |

### `frontend/package.json`
| Script | Command | Notes |
|---|---|---|
| `npm run dev` | `next dev` | Starts Next.js 16 dev server on port `3000` |
| `npm run build` | `next build` | Outputs `.next/standalone` |
| `npm run start` | `next start` | Starts production server |
| `npm run lint` | `eslint .` | Uses `eslint-config-next` 16.4.3 |
| *(tests)* | None | No frontend test script or test files exist in the repository |
