# Local search and answer benchmarks

Recorded on 22 December 2026 at 14:32 UTC. [Raw samples](local.json) · [Runner](../../tests/performance/benchmark.mjs)

Windows host running Node 22.19.0 against Docker Desktop with 8 logical CPUs and 3,948,584,960 bytes of Linux memory available to the engine. Local MiniLM embeddings, PostgreSQL 17 with pgvector, and a separate Redis 7 ranking cache. No cloud inference.

## Search over localhost

Each row represents 120 authenticated POST requests to search, with top K set to five. HTTP time includes body parsing on the client. Retrieval time comes from Server-Timing and includes authorization, rank cache lookup or local embedding and ranking, and passage reads. Latencies in milliseconds use nearest-rank percentiles.

| Clients | Cache | HTTP P50 | P95 | P99 | Retrieval P50 | P95 | P99 | Requests/s |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Bypass | 18.90 | 51.07 | 154.93 | 10.81 | 37.36 | 147.60 | 38.27 |
| 1 | Warm | 7.97 | 13.21 | 22.36 | 2.58 | 4.14 | 6.81 | 114.13 |
| 4 | Warm | 14.03 | 33.25 | 36.18 | 3.83 | 11.66 | 25.67 | 229.99 |
| 4 | Bypass | 23.68 | 38.09 | 50.89 | 14.24 | 26.66 | 30.97 | 151.87 |

All 480 measured requests succeeded and reproduced the original ordered chunk IDs. Six initial misses populated Redis before the timed runs. The analytics endpoint counted 240 hits and 6 misses (97.56% of lookups), excluding the 240 explicit bypasses. This intentionally repetitive workload measures reuse, not an expected user hit rate. Bypass still uses a running model and database with warm OS caches.

## Processing and quality

Six single-sentence synthetic TXT files took 3.43 s from the first upload through observing all six completed, including polling at one-second intervals. Successful worker attempts measured by PostgreSQL had P50 126.51 ms, P95 849.91 ms and P99 897.47 ms using continuous interpolation. With only six jobs these tail figures are descriptive.

The expected version and text ranked first for 6 of 6 distinct questions (MRR 1.0). Repeated requests do not increase this evaluation set. One fixed run, tiny documents, sequential test rounds, one account and local loopback limit generalization. These results do not establish capacity, production latency or accuracy on larger collections. The benchmark leaves a local test account and synthetic fixtures. Run it against a development instance only.

## Local answer and invalidation

One additional request to /ask took 35.96 seconds including retrieval and CPU generation. The answer “Notice period is 60 days.” matched the expected version, page 1, and the retrieved source text. This is a single citation check, not a general accuracy estimate. After the source was deleted, the previously warmed search returned HTTP 404 as expected. These checks were outside the search timing rounds.
