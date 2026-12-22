# DocIntel user and API guide

## Verify the schema
Run `npm ci` and `node --test tests/schema.test.mjs` with Node 22. The test loads the real SQL in disposable PGlite with pgvector. No cloud credentials required.

[Architecture and release gates](architecture.md) · [Database migration](../packages/database/migrations/001_initial.sql)

## Database relationships
Edges show dependencies. See SQL for optional and composite keys. Documents also point to their current version through a deferred constraint.

```mermaid
erDiagram
  users ||--o{ organizations : links
  organizations ||--o{ organization_members : links
  users ||--o{ organization_members : links
  organizations ||--o{ workspaces : links
  users ||--o{ workspaces : links
  organization_members ||--o{ workspaces : links
  workspaces ||--o{ workspace_members : links
  users ||--o{ workspace_members : links
  users ||--o{ sessions : links
  sessions ||--o{ refresh_tokens : links
  users ||--o{ auth_tokens : links
  workspaces ||--o{ folders : links
  folders ||--o{ folders : links
  workspaces ||--o{ tags : links
  workspaces ||--o{ collections : links
  workspaces ||--o{ documents : links
  users ||--o{ documents : links
  folders ||--o{ documents : links
  workspaces ||--o{ document_versions : links
  documents ||--o{ document_versions : links
  workspaces ||--o{ document_permissions : links
  users ||--o{ document_permissions : links
  documents ||--o{ document_permissions : links
  workspace_members ||--o{ document_permissions : links
  workspaces ||--o{ document_tags : links
  documents ||--o{ document_tags : links
  tags ||--o{ document_tags : links
  workspaces ||--o{ collection_documents : links
  documents ||--o{ collection_documents : links
  collections ||--o{ collection_documents : links
  workspaces ||--o{ document_pages : links
  document_versions ||--o{ document_pages : links
  workspaces ||--o{ document_chunks : links
  document_versions ||--o{ document_chunks : links
  workspaces ||--o{ processing_jobs : links
  document_versions ||--o{ processing_jobs : links
  workspaces ||--o{ outbox_events : links
  workspaces ||--o{ conversations : links
  users ||--o{ conversations : links
  workspaces ||--o{ conversation_documents : links
  document_versions ||--o{ conversation_documents : links
  conversations ||--o{ conversation_documents : links
  workspaces ||--o{ messages : links
  conversations ||--o{ messages : links
  messages ||--o{ source_citations : links
  conversation_documents ||--o{ source_citations : links
  document_chunks ||--o{ source_citations : links
  workspaces ||--o{ analysis_runs : links
  users ||--o{ analysis_runs : links
  workspaces ||--o{ analysis_sources : links
  document_versions ||--o{ analysis_sources : links
  analysis_runs ||--o{ analysis_sources : links
  document_chunks ||--o{ analysis_sources : links
  workspaces ||--o{ usage_logs : links
  users ||--o{ usage_logs : links
  workspaces ||--o{ audit_logs : links
  users ||--o{ audit_logs : links
  messages ||--o{ retrieval_metrics : links
```

## Development environment

Use Node 22 and npm. Run `npm ci`, `npm run build` and `npm test`. The Supertest suite uses an in-memory mail callback and disposable PostgreSQL. It exercises two accounts, verification, tenant listing, role denial, session revocation, token replay, password reset, origin checks and rate limiting.

With a running Linux Docker engine, run `docker compose up --build --wait` then `node tests/compose.mjs`. This creates a randomly named local verification account. Inspect mail at http://localhost:8025 and database readiness at http://localhost:4000/health/ready. Stop with `docker compose down`. PostgreSQL applies the initial SQL on first volume creation only.

### API quick reference

Send JSON to http://localhost:4000/api/v1 with Origin set to http://localhost:4000 on mutations. Under /auth, POST register with name, email and password (12–128 characters). POST verify-email with the token from Mailpit. POST login with email and password. Keep accessToken in memory and use Bearer authentication for GET /workspaces and GET /auth/sessions. POST /auth/refresh rotates the HttpOnly cookie. Serialize refresh calls because replay revokes the session. DELETE /auth/sessions/{id} revokes one session. POST logout or logout-all under /auth to end access.

POST /auth/forgot-password or /auth/resend-verification with email. POST /auth/reset-password with token and password. Mailpit is only for local testing. Set a random JWT_SECRET of at least 32 bytes for persistence across restarts. Without one, restarting the API invalidates tokens.

This is a development environment. The model service runs locally. Rate limits are per process. Shared Redis limits, durable email delivery, production secrets, automated migrations for existing volumes and deployment hardening remain open.

### Example search request

After login, get the workspace ID from GET /api/v1/workspaces. Use GET /api/v1/workspaces/{workspaceId}/documents and choose a completed row. Use its version_id for search and its id for operations on the document itself. Replace the placeholders below with these values. Keep the access token out of logs.

```http
POST /api/v1/workspaces/{workspaceId}/search HTTP/1.1
Host: localhost:4000
Origin: http://localhost:4000
Authorization: Bearer {accessToken}
Content-Type: application/json

{
  "question": "What is the notice period?",
  "versions": ["{version_id}"],
  "topK": 5
}
```

Search returns a JSON array of ranked passages. Read content, title, version_id and page from each result. Change the suffix to /ask for a JSON object with answer and sources. An empty sources array means there was insufficient verifiable evidence.

| HTTP status | Client action |
| --- | --- |
| 202 on delete | Remove the file from view. Object cleanup is pending. |
| 400 | Check the input fields and version IDs. |
| 401 | Refresh once or sign in again. |
| 403 or 404 | Verify the origin and current membership. Inaccessible resources can appear missing. |
| 409 on upload | Check for duplicate content. |
| 413 or 415 | Check the size, type and signature of the uploaded file. |
| 429 | Wait for the rate window to reset. |
| 503 | Check local dependencies before retrying. Verify the outcome of writes first. |

## Local document library

Open http://localhost:4000/register after Compose becomes healthy. Create an account and copy the verification code from http://localhost:8025. The React client is served by Express in the development image so cookies and API requests share an origin. The initial dashboard lists your workspaces and a private library for each.

The library accepts up to ten files per selection, sending one multipart request at a time. Each request is limited to 25 MiB. The server checks extensions against signatures and checks text for valid UTF-8. Structural parsing and OCR are deferred to ingestion. The API currently buffers each upload in memory. Limit concurrent clients during development.

The document endpoint is /api/v1/workspaces/{workspaceId}/documents. POST a multipart file under file. GET accepts search, sort, offset, folder, tag and collection. POST /folders, /tags or /collections with a name to create workspace labels. PATCH /{id} with title, folder, tags and collections. GET and POST /{id}/versions list and append revisions. GET /{id}/versions/{versionId} downloads an authorized revision. DELETE /{id} purges metadata and schedules object cleanup. Owners must remain workspace and organization members. Sharing grants are not enabled yet.

The database stores version metadata and an ingest outbox event. BullMQ workers read pending events and process files asynchronously. MinIO runs on the private Compose network. Only use the default credentials for local development. The API uses the development root account. A production setup needs scoped storage credentials and reconciliation of orphaned uploads after database failures.

The MinIO Dockerfile builds [upstream source](https://github.com/minio/minio/tree/9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a) with Go. The first build downloads dependencies and can take several minutes. Review its AGPL license before distribution.

Run `npx playwright test tests/e2e` against the running stack. Windows uses installed Edge. On Linux install Chromium with `npx playwright install --with-deps chromium`. Tests create local accounts and sample documents.

## Extraction and recovery

The worker dispatches outbox events using stable BullMQ IDs. It checks the object digest, calls FastAPI over the internal network, and replaces extracted pages in a database transaction. The worker retries up to three attempts with exponential backoff. A failed version exposes a manual retry. GET /{id}/versions/{versionId}/pages returns extracted text in source order. POST /{id}/versions/{versionId}/retry schedules another job for a failed version.

The library polls active jobs. Completed means text extraction and vector indexing finished. The Python service limits PDFs to 300 pages and OCR to English. It falls back to Tesseract only on pages without text. Mixed pages, unusual layouts, handwriting and DOCX table ordering can reduce fidelity. TXT and DOCX use one logical page. These are local development defaults.

Run `docker compose run --rm --no-deps -v ./tests/fixtures:/fixtures:ro ai python -m pytest -q -p no:cacheprovider` for the seven extraction checks. The generated fixtures contain only synthetic text. The Compose test also uploads an intentionally invalid PDF to exercise failure handling.

## Local retrieval

Select completed documents in the library. Use Semantic search for ranked passages or Ask for a short source quote. Expand a result to read the underlying passage. The development UI uses current versions. POST /api/v1/workspaces/{workspaceId}/search or /ask with question, versions (one to twenty authorized version UUIDs) and optional topK (1–12).

During image build, the models service fetches pinned quantized ONNX weights for [MiniLM](https://huggingface.co/Xenova/all-MiniLM-L6-v2) and [Qwen2.5 0.5B Instruct](https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct). The weight downloads total about 535 MB. The model server checks SHA-256 against pinned digests. Inference requires no cloud account. The backend sends passages to the internal models container only.

The tokenizer splits each page into overlapping windows. CHUNK_SIZE and CHUNK_OVERLAP apply to newly indexed versions. Retrieval uses exact cosine distance over a materialized permission-scoped set plus PostgreSQL full-text ranking. RRF merges top-20 lists. Exact ranking trades speed for recall on small selections and does not use HNSW in this query. Candidate similarity threshold 0.35 is provisional. The local generator sees at most 2,600 characters and returns only a quote that can be matched back to a retrieved passage. This limits hallucinations but can reject valid paraphrases. Verbatim matching does not prove relevance. Generation can be slow on CPU. No throughput or accuracy guarantees have been established.

Generated test files are synthetic. tests/compose.mjs evaluates the scanned notice against a distractor contract, checks source identity, and requests an unsupported fact. tests/retrieval.test.mjs covers changed numbers and an instruction-bearing passage. These checks do not constitute a benchmark.

## AI workspace

From the dashboard, select **Open AI workspace** for a workspace. Check up to 20 completed files and enter a question. Press Enter to send or Shift+Enter for another line. On narrow screens switch between Files, Chat and Source. Select a file name to preview without changing the selection.

Conversations appear after the first successful answer. Follow-ups keep the same versions. Select New chat to change them. Reopening a thread fetches its history from PostgreSQL and checks every pinned version. Uploading a new version preserves previous references. Deleting a document also deletes conversations that reference it, including multi-document chats.

Select a citation to open the stored version at its source page. React-PDF uses a local worker. When a matching text layer is available the matching spans are highlighted. Scanned pages show the OCR excerpt above the image. DOCX and TXT previews show extracted text. Image previews show the original file. The current viewer loads the entire file but renders one PDF page at a time.

### Conversation API

Use the same authenticated workspace path as search with suffix /conversations. GET lists the newest 25 conversations with optional offset. GET /{id} returns the pinned versions, messages and citations. POST accepts question, versions, optional topK and an optional conversation UUID for follow-ups. The response is newline-delimited JSON. Status events arrive during retrieval and generation. Answer fragments and the final thread are sent only after quote verification and transaction commit. This is not token-by-token inference. Short pronoun-based follow-ups reuse the preceding question. Long-range conversation understanding is limited.

Run `npm test` for API and isolation checks and `npx playwright test tests/e2e/chat.spec.ts` against the running Compose stack for a synthetic two-page PDF test. Local CPU generation may take several minutes.

### Verified example

![Local browser test with a synthetic two-page PDF](phase6-workspace.png)

The Phase 6 Edge test generated a two-page PDF and obtained the correct 60-day quote with a page-two citation. It checked the matching text layer, reloaded the chat, reopened it from history and followed the citation at 390px width. The API isolation test uses simulated inference for repeatable follow-up and authorization checks. The browser test uses the local model.

## Local document analysis

From the dashboard select **Analyze documents**. Check completed files or expand **Earlier versions** to include revisions. Choose a mode and click **Run analysis**. Every successful run is saved in PostgreSQL. Open a finding's page reference to inspect the highlighted evidence. JSON and CSV include the full report even when a filter is active. The browser only downloads the format requested.

![Synthetic test documents compared using DocIntel](phase7-comparison.png)

- Executive, detailed and takeaway modes return up to 3, 12 and 5 source passages per document. Local MiniLM ranks sentences by relevance to the document centroid with a penalty for redundancy. Chapter summaries select up to two passages per detected section, falling back to page groups. Actions and dates/entities use patterns. Summaries retain original wording.
- Compare two to five sources. Choose a baseline to compare each other version against it. MiniLM cosine similarity pairs passages greedily above a 0.58 threshold. Number and negation changes flag possible conflicts. An unmatched heading or passage indicates a failed pairing, not proof that a section was removed.
- Extraction uses English text patterns for labeled names, organizations, dates, currency amounts and invoice IDs. It also identifies headings, pipe-separated table rows and frequent keywords. Check OCR output and ambiguous fields manually. Table structure may be lost during PDF extraction.
- Five versions and two million combined characters per request. Semantic modes sample up to 240 passages per version and disclose sampling. Extraction, actions and entity lists scan all accepted passages. Limits include 25,000 passages per version and 2,000 findings per report. Reports are synchronous. Large inputs can take longer than the local timeout.
- All analysis runs on the local Docker network. No external model API is required. Results depend on the pinned versions and remain accessible only to their authorized owner. Deleting a document deletes saved analyses using it, including comparisons.

### Analysis API

Under /api/v1/workspaces/{workspaceId}/analysis use POST with a mode and an ordered array of version UUIDs named versions. Modes are executive, detailed, takeaways, chapters, actions, entities, compare and extract. Source 1 is the baseline. GET lists 20 reports per page with offset. GET /{id} reopens a report. Append ?format=json or ?format=csv to download it. CSV uses one record per source passage with a shared finding number. Potential formula prefixes are escaped for spreadsheet readers. JSON preserves unmodified values and nested citations.

### Verification

Run npm test and npx playwright test tests/e2e/analysis.spec.ts. For the Python tests in PowerShell use the command below.

```powershell
Get-Content -Raw -Encoding utf8 tests/test_analysis.py | docker compose exec -T models python -
```

The local Edge test uses synthetic payment terms of 30, 45 and 60 days, exercises all eight modes, inspects both export files, reopens saved history, and checks the narrow layout. These fixtures verify behavior on known examples and do not estimate general extraction accuracy.

## Workspace analytics

Choose **View analytics** in a dashboard workspace. Select today or the last 7, 30 or 90 calendar days including today (UTC). The page shows only your own activity. Refresh to fetch recent measurements. The current document count, latest-version status and bytes across all versions are snapshots independent of the date filter. Counts of retained replies and analyses use their creation dates and can decrease after deletion.

The API endpoint is GET /api/v1/workspaces/{id}/analytics?days=7. It requires active workspace and organization membership. PostgreSQL computes continuous P50, P95 and P99 from real observations. Samples cover successful authenticated library, analysis, chat, ask and search operations since instrumentation began. The API timer starts after authentication and ends when Express finishes writing the response. Authentication, analytics reads and failed requests are excluded. Metrics writes are best effort after the response, so a read immediately afterwards can lag. Usage rows contain operation categories, internal workspace and account IDs, timings and cache outcomes. They exclude request and document contents. No automatic log retention period is configured.

Retrieval includes the initial access check, cache operations, fetching current passages and, on a miss, local embedding and PostgreSQL ranking. Generation is included only in the parent request. Processing measures retained completed worker jobs from the final attempt start to completion, excluding time waiting in the queue. A dash means there are no samples.

### Redis and local performance

Search, Ask and chat share a dedicated 48 MiB Redis instance with LRU eviction, persistence disabled and a default five-minute lifetime. BullMQ uses its own Redis instance. The hashed key includes workspace, account, permission revision, membership roles, model/ranking revision, sorted version IDs, exact query and top K. Only chunk identifiers and scores are cached. On every lookup PostgreSQL verifies permissions and reads current text and titles. Deleted or disabled versions are denied even while keys remain in Redis. Reindexed chunk IDs force a new ranking. Redis failures fall back to local retrieval. Set CACHE_TTL_SECONDS to 1–3600 before starting Compose to change the lifetime.

The search response exposes X-DocIntel-Cache and Server-Timing. A Cache-Control request value of no-cache bypasses Redis reads and writes. The hit rate divides hits by hits plus misses. Bypasses and cache outages are excluded. Startup applies idempotent indexes from packages/database/migrations/002_analytics.sql for existing development volumes.

Run node tests/performance/benchmark.mjs with the local Compose stack running. It uses a separate random test account and synthetic files, leaves test data in the local stack and replaces docs/benchmarks/local.json. Run npx playwright test tests/e2e/analytics.spec.ts for browser checks. See [measured results and methodology](benchmarks/README.md).

![Analytics from a separate Edge test with one uploaded file and two searches](phase8-analytics.png)

The benchmark ran 480 searches on six synthetic TXT files. With one client, median search latency was 18.90 ms bypassing Redis and 7.97 ms warm. With four clients, the corresponding medians were 23.68 ms and 14.03 ms. A separate local answer took 35.96 seconds. Search latency excludes answer generation.
