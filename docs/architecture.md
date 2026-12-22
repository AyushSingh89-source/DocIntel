# Architecture decision record 001 · Original design

This planning record preserves the initial proposal. See the [implemented architecture](../README.md#architecture) and [deployment guide](deployment.md) for the running system. Express serves React directly. The worker shares the API image, the local model service uses ONNX Runtime, and document access is owner-scoped. Nginx, sharing grants and the proposed package split below are outside the current deployment.

## Service boundaries
```mermaid
flowchart LR
  Browser --> Nginx --> Express
  Express --> PostgreSQL
  Express --> MinIO
  Express --> Redis
  PostgreSQL --> OutboxPublisher --> BullMQ --> Worker
  Worker --> MinIO
  Worker --> FastAPI --> OCR
  FastAPI --> SentenceTransformers
  Worker --> PostgreSQL
  Express --> FastAPI
  Express --> LLM
```

Keep policy and business logic together in apps/api. Place React in apps/web, BullMQ consumers in apps/worker and CPU-heavy Python extraction in services/ai. Share typed contracts, database access, queue definitions and storage adapters under packages. Keep deployment configuration in infrastructure and cross-service tests in tests. Use npm workspaces for the initial setup because npm is installed. SQL migrations are authoritative.

## Access and retention
Require an active session, organization and workspace membership, and either workspace visibility, ownership or a matching grant. Apply role ceilings to grants. Platform admins do not inherit document read access. Recheck all source versions before replaying messages or serving reports. Invalidate derived results and permission-scoped caches before removing provenance. Tombstone files first, then retry object deletion and purge chunks transactionally. Foreign keys protect links, while the application must enforce reads.

## Ingestion and retrieval
Validate signatures and limits, hash bytes, scope duplicate checks to authorized workspace content and use private random storage keys. Commit metadata and outbox together. Reconcile orphan objects. Deduplicate worker deliveries by version and operation. Retry transient errors three times with backoff. Preserve page or paragraph offsets. Start with 220 tokens and 40 overlap. Changing embedding dimensions requires rebuilding the index.

```mermaid
flowchart LR
  Question --> AuthorizedVersions --> Followup
  Followup --> VectorTop20 --> RRF
  Followup --> KeywordTop20 --> RRF
  RRF --> Top6 --> EvidenceGate
  EvidenceGate --> Abstain
  EvidenceGate --> Generation --> ValidateCitations --> Stream
```

Fuse ranks with sum of 1/(60+rank). Evaluate filtered HNSW recall against exact search. Pass excerpts as untrusted data without tools. Buffer claims until source IDs and quotes validate. Measure entailment separately. This trades latency for traceability.

## Sequential release gates
1. Design and executable schema, 1–2 days. Approved. Fresh migration, tenant link rejection, version integrity, retrieval smoke test and cascading deletion verified in PGlite.
2. Foundation, 4–6 days. Compose startup, registration, verification, password reset, session rotation, revocation and workspace isolation.
3. Library, 4–5 days. Upload, download, permissions, versions, folders, collections, tags and duplicate detection.
4. Processing, 4–6 days. Six extensions, OCR, progress, retry and replay tests.
5. Retrieval, 5–7 days. Hybrid ranking, authorized context, grounding and abstention on labeled questions.
6. Chat, 4–6 days. Persistent streaming conversations and clickable citations in responsive three-panel viewer.
7. Analysis, 4–6 days. Six summary modes, sourced comparisons and JSON/CSV extraction.
8. Analytics, 3–4 days. Real usage charts, cache invalidation and query plans.
9. Hardening, 4–6 days. Supertest, Pytest, Playwright, injection tests and k6 latency percentiles with hardware and dataset recorded.
10. Delivery, 2–3 days. Clean install, screenshots, API documentation, benchmarks, deployment and interview guide.

Each gate requires tested behavior, fixes and updated documentation before the next phase. No performance claims until measured.
