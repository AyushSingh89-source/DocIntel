# DocIntel

**Search private documents, compare revisions and verify AI answers against the original page.**

When a supplier changes a contract, finding the words “notice period” is only the first step. You need the right revision, the exact clause and a way to check it. DocIntel keeps each uploaded version, indexes its pages and links answers back to the evidence. OCR, embeddings, analysis and generation run locally on CPU.

[Quick start](#quick-start) · [User and API guide](docs/guide.md) · [Deployment](docs/deployment.md) · [Security](SECURITY.md) · [Interview guide](LEARNING.md)

![The chat workspace with selected files, a grounded answer and its page-two PDF citation](docs/phase6-workspace.png)

## Quick start

Install Docker with Linux containers and Compose v2. From the repository root run

```sh
docker compose up --build -d --wait --wait-timeout 240
```

The first build downloads dependencies and approximately 535 MB of model weights. No AI keys are needed. The API serves the compiled React client.

1. [Create an account](http://localhost:4000/register). Use a password of at least 12 characters. Copy the verification code from [local Mailpit](http://localhost:8025), verify and sign in.
2. Upload the three synthetic files in [examples](examples). Wait for **completed**. The default configuration also accepts PDF, DOCX, JPG and PNG, up to 25 MiB each.
3. Open **Analyze documents** and compare January against April. Check the change from 30 to 60 days in the original text. Export the report as CSV or JSON.
4. Open **AI workspace**, select only the April agreement and ask “What is the notice period?” Follow the citation. Use **Semantic search** in the library to inspect ranked passages without waiting for generation.
5. Try **Extract** on the invoice. Check the amount and due date against the source. **View analytics** shows processing activity, latency and cache outcomes.

Use `docker compose stop` to pause and `docker compose start` to resume. Keep the volumes. Removing them can erase documents and accounts.

## Product tour

![Library with local uploads and navigation](docs/library.png)

| Comparison with linked evidence | Analytics from real test requests |
| --- | --- |
| ![Document comparison](docs/phase7-comparison.png) | ![Workspace analytics](docs/phase8-analytics.png) |

The [mobile library](docs/library-mobile.png) supports dark mode. Conversations pin exact versions so a later upload leaves earlier citations intact. Deleting a file removes dependent chats and reports. Summaries select passages, comparisons flag possible differences and structured extraction uses English patterns.

## Architecture

```mermaid
flowchart LR
  UI[React and TypeScript] -->|same origin| API[Express API]
  API --> DB[(PostgreSQL 17 + pgvector)]
  API --> S3[(MinIO originals)]
  API --> Cache[(Redis rank cache)]
  API --> Mail[Mailpit]
  DB -->|ingestion outbox| W[BullMQ worker]
  W <-->|jobs| Q[(Redis queue)]
  W --> S3
  W --> OCR[FastAPI + Tesseract]
  W --> M[ONNX Runtime]
  API --> M
  W -->|pages and vectors| DB
  subgraph Local inference
    OCR
    M
  end
```

React Query manages library requests and React-PDF renders one page at a time. PostgreSQL holds access rules, history, text and embeddings together. A separate worker keeps OCR out of upload requests. Two Redis instances let the cache evict entries without evicting queued jobs.

### Retrieval and generation

```mermaid
flowchart TD
  A[Authorized versions] --> B[Page text and OCR]
  B --> C[Overlapping token windows]
  C --> D[MiniLM embeddings and full-text index]
  Q[Question] --> P[Check ownership and memberships]
  P --> R{Rank cache hit?}
  R -->|No| V[Cosine and lexical top 20]
  D --> V
  V --> F[Reciprocal rank fusion]
  F --> E[Read current authorized passages]
  R -->|Yes| E
  E --> S[Search results]
  E --> G[Filter evidence and prompt local Qwen2.5 0.5B]
  G --> H{Can the quote be verified?}
  H -->|Yes| I[Recheck access and return page citation]
  H -->|No| J[Abstain]
```

Exact cosine search favors recall on small scoped selections. Cost grows with selected chunks. Verbatim quote validation limits unsupported wording but can reject useful paraphrases. A matching quote can still be irrelevant.

### Data model

```mermaid
erDiagram
  users ||--o{ workspace_members : joins
  workspaces ||--o{ workspace_members : contains
  workspaces ||--o{ documents : holds
  documents ||--o{ document_versions : tracks
  document_versions ||--o{ document_chunks : indexes
  document_versions ||--o{ processing_jobs : requires
  conversations ||--o{ conversation_documents : pins
  document_versions ||--o{ conversation_documents : identifies
  conversations ||--o{ messages : records
```

[Full relationship diagram](docs/guide.md#database-relationships) · [SQL migrations](packages/database/migrations)

## Repository map

| Path | Responsibility |
| --- | --- |
| [apps/web](apps/web) | React UI, responsive views, PDF preview |
| [apps/api](apps/api/src) | Express routes, access checks, retrieval, jobs and metrics |
| [services/ai](services/ai) | Python extraction and OCR |
| [services/models](services/models) | Local ONNX inference and analysis |
| [infrastructure](infrastructure) | MinIO build |
| [tests](tests) | API, browser, recovery and performance suites |

## API and configuration

The local defaults work without an environment file. For persistent sessions, set an independent random `JWT_SECRET` of at least 32 bytes in a private `.env`. Configure storage and database credentials before first initialization. See [.env.example](.env.example) and the [operations guide](docs/deployment.md).

Use `/api/v1` and send the exact configured Origin on mutations. After email verification, log in and send the returned access token as a Bearer token. Workspace routes below follow `/workspaces/{workspaceId}`.

| Method and path | Purpose |
| --- | --- |
| GET /documents | Filter and page through files |
| POST /documents | Upload multipart field `file` |
| POST /search or /ask | Send `question` and an array of version IDs named `versions` |
| POST /conversations | Receive newline-delimited progress and a verified thread |
| POST /analysis | Send `mode` and ordered `versions` |
| GET /analysis/{id}?format=csv | Download a saved analysis |
| GET /analytics?days=7 | Read scoped metrics |

See the [route reference](docs/guide.md#api-quick-reference) for registration, refresh rotation, document revisions and exports.

## Verification and results

With Node.js 22 and the stack running, execute

```sh
npm ci
npm run build
npm test
node tests/compose.mjs
npx playwright test tests/e2e --workers=1
```

Windows tests use Edge. Install Chromium with `npx playwright install --with-deps chromium` on Linux. Integration tests create synthetic local accounts and files. [Hosted CI](.github/workflows/ci.yml) checks the build, Compose configuration, Python syntax, API behavior and analysis with synthetic vectors. Run [OCR, model, browser and recovery tests](docs/benchmarks/phase9.md#reproduce-from-the-repository-root) locally. Use the separate test project for service interruptions.

| Concurrent clients | Mixed reads/s | Warm search p95 | Bypassed search p95 |
| ---: | ---: | ---: | ---: |
| 1 | 117.3 | 10.83 ms | 18.67 ms |
| 4 | 257.8 | 25.41 ms | 39.80 ms |
| 8 | 308.6 | 38.07 ms | 62.54 ms |

The [k6 run](docs/benchmarks/phase9.md) completed 7,800 reads with zero failed checks on Docker Desktop with 8 logical CPUs and 3.68 GiB. Each run shared one account and one short document. These short bursts mixed listing, warm search and bypassed search. They exclude generation. A [separate six-document evaluation](docs/benchmarks/README.md) recorded one local answer at 35.96 seconds. Cold requests have also failed under memory pressure.

## Security and limits

The development stack binds the web app and test mailbox to loopback. Anyone who can access Mailpit can read reset codes. Keep it private. The [security guide](SECURITY.md) covers session revocation, rate limits, storage cleanup and recovery.

English OCR can miss mixed layouts. The generator sees limited evidence and may abstain. Access is owner-scoped. Sharing grants, distributed rate limiting and automated restore verification remain future work. A larger labeled evaluation set and sustained multi-account load tests would help quantify retrieval quality and capacity before scaling.
