# DocIntel interview guide

## A 60-second walkthrough

“I built a local document workspace for checking claims against private files. A user can compare two agreements, ask about the notice period and follow a citation to the exact version and page. The API commits version metadata and an ingestion event together. A background worker extracts text, runs OCR when needed and stores embeddings in PostgreSQL. At query time I combine semantic and keyword rankings, then check the generated quote against the retrieved text. The biggest trade-off is CPU latency. Search can be fast while a local answer can take tens of seconds or longer.”

Demonstrate this with the [three examples](examples). Compare January to April, select only April for chat, and inspect the citation. Ask an unrelated question to show abstention. Explain that the January and April examples are separate files. Use **Upload new version** on a document to demonstrate revision history.

## Trace one upload

1. [The React library](apps/web/library.tsx) uses XMLHttpRequest to show upload progress. React Query polls active processing states. A transfer reaching 100% only means the bytes were sent.
2. [The document router](apps/api/src/library.ts) checks membership, size and format. Original bytes go to private MinIO. PostgreSQL stores the storage key, digest and version metadata. A transaction also inserts an outbox event.
3. [The worker](apps/api/src/worker.ts) publishes to BullMQ with a stable event ID. A crash between database commit and queue publication leaves a recoverable event. Repeated delivery is possible. Replacing derived rows in a transaction makes retries safer.
4. Python extracts native text per page and uses Tesseract for pages that lack text. A scanned image with an existing partial text layer illustrates why OCR fallback can still miss content.
5. [The model service](services/models/main.py) splits pages into 220-token windows with 40 tokens of overlap. The stride is 180. A 500-token page needs three windows. More overlap protects boundary context but costs storage and ranking work.

**Failure question** — Why use an outbox if Redis persists jobs? A queue cannot make a PostgreSQL commit and a separate Redis write atomic. The outbox records the intent within the database transaction. It also cannot make object storage transactional. An interrupted upload can leave a private orphan, which motivates a future reconciliation tool.

## Explain the ranking with numbers

[Retrieval code](apps/api/src/retrieval.ts) starts from authorized versions. MiniLM encodes text into 384-dimensional vectors. Cosine similarity compares direction. PostgreSQL full-text search also rewards matching terms, which helps with exact identifiers. Both produce up to 20 candidates.

Reciprocal rank fusion adds 1 / (60 + rank) for each list containing a chunk. A chunk ranked second and third scores about 0.0320. A chunk ranked first in only one list scores about 0.0164. Combining ranks avoids directly comparing incompatible raw scores. The default result count is six.

Exact vector comparison costs roughly O(N × d) across N eligible chunks of dimension d before ranking. HNSW can reduce query work using a proximity graph but consumes memory and can miss relevant neighbors under restrictive filters. Evaluate recall against exact results before switching.

**Quality question** — What prevents hallucinations? Candidate filtering, a constrained prompt, abstention and exact quote checks reduce unsupported answers. They do not establish entailment. A quote from the wrong clause can be verbatim. Evaluate retrieval recall, citation page accuracy and answer correctness separately with labeled examples. Include unanswerable questions and similar-looking revisions.

## Follow a chat turn

[Chat](apps/api/src/chat.ts) pins versions and rechecks authorization. Status events travel as newline-delimited JSON. Answer fragments follow validation and persistence. The UI can show progress while retaining the ability to reject a quote before revealing it. PDF page references work even on scans, but precise highlighting depends on a text layer.

[Analysis](services/models/analysis.py) takes a different path. Summaries select relevant sentences while penalizing redundancy. Comparison greedily pairs similar passages and looks for changes in numbers or negation. Greedy matching is simple and can mispair repetitive clauses. Extraction uses patterns that can miss unusual invoice layouts. Ask the user to verify the linked source before relying on a finding.

## Explain security and operations

- **Identity** — Argon2id stores password hashes. Short-lived access tokens identify a session. Refresh rotation makes reuse detectable. A database lookup allows revocation before access-token expiry. Serializing refresh calls avoids accidental replay.
- **Access** — A valid session alone does not authorize any specific file. Check organization, workspace, ownership and pinned versions. Parameterized SQL separates values from query syntax. File signatures supplement extensions.
- **Caching** — Cache IDs and scores, then re-read authorized text. Include user, workspace, permissions, query and version selection in the key. An evictable cache can disappear without losing jobs because BullMQ has separate Redis storage.
- **Recovery** — The [outage suite](tests/recovery.mjs) checks queued ingestion, cache fallback, extractor retries, deferred object deletion and database reconnection. A passing restart test says nothing about recovering a lost disk.
- **Privacy** — Internal model networking keeps inference local. The host still stores originals, extracted text, embeddings and emails. Operating-system permissions, disk encryption and access to the Docker daemon remain important.

## Defend the benchmark

At eight virtual users, the [recorded k6 run](docs/benchmarks/phase9.md) completed 4,800 mixed reads in 15.552 seconds, about 308.6 requests per second. Warm search p95 was 38.07 ms and bypassed p95 was 62.54 ms. The observed reduction was about 39%. The p95 describes the 95th percentile of sampled request durations. It is not an average or a latency guarantee.

Do not describe this as 309 generated answers per second. Users shared one synthetic account and one small document. Generation was excluded. A separate answer took 35.96 seconds. The next experiment should vary accounts, document count, query diversity and cold-start state, record errors and memory, and compare repeated runs at a fixed arrival rate.

## Code review practice

- Trace one reset request through [authentication](apps/api/src/app.ts) and [the API tests](tests/auth.test.mjs). Identify when old tokens become invalid.
- Trace a deletion during a storage outage. Explain why a 202 response can be correct and how pending work becomes observable.
- Use [the migration](packages/database/migrations/001_initial.sql) to explain why a document and its immutable source versions have different IDs.
- Explain what changes when replacing MiniLM. Plan a separate embedding revision, reindexing, evaluation, cache invalidation and a rollback path.
