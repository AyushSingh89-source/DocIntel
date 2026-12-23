# Load testing and failure recovery

[Captured measurements](phase9.json) · [k6 workload](../../tests/performance/load.js) · [Recovery checks](../../tests/recovery.mjs)

## Local load

Docker Desktop on Windows exposed 8 logical CPUs and 3.68 GiB to Linux. The existing development stack stayed up. k6 1.4.2 ran inside the separate Compose project against the API over the Docker network. Each run registered a new synthetic user, verified email in Mailpit, indexed one short TXT document and primed one query. Virtual users shared that account. Each user ran 600 sequential requests without think time, evenly split across the three operations. Checks required HTTP 200, the expected document or top version, and HIT or BYPASS on searches.

| Users | Requests | Failed checks | Seconds | Requests/s |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 600 | 0 | 5.114 | 117.3 |
| 4 | 2,400 | 0 | 9.311 | 257.8 |
| 8 | 4,800 | 0 | 15.552 | 308.6 |

Latency in milliseconds uses k6 HTTP duration. Throughput divides request count by time from scenario start to the last measured response. Setup and indexing are excluded.

| Users | Operation | p50 | p95 | p99 |
| ---: | --- | ---: | ---: | ---: |
| 1 | List | 4.05 | 6.35 | 8.16 |
| 1 | Warm search | 6.05 | 10.83 | 13.53 |
| 1 | Bypass | 12.56 | 18.67 | 27.99 |
| 4 | List | 7.35 | 17.37 | 26.94 |
| 4 | Warm search | 11.71 | 25.41 | 36.41 |
| 4 | Bypass | 20.34 | 39.80 | 51.55 |
| 8 | List | 13.64 | 26.74 | 38.17 |
| 8 | Warm search | 21.27 | 38.07 | 59.97 |
| 8 | Bypass | 33.61 | 62.54 | 92.88 |

All 2,600 deliberately warmed lookups hit Redis. Another 2,600 bypassed it and used local embeddings and PostgreSQL. This controlled hit rate says little about organic traffic. The runs measure short bursts on a tiny corpus. They exclude concurrent generation, uploads, TLS, browser rendering and sustained resource pressure. Use the [six-document evaluation](README.md) for multi-file retrieval and separate generation measurements.

## Service interruptions

Each time starts just before Docker Compose starts the stopped service and ends after the application assertions. It includes Docker startup, health probes, polling and SQL checks. The outage itself and initial retry delays are excluded. Each scenario ran once in the successful suite.

| Service | Seconds | Verified behavior |
| --- | ---: | --- |
| Worker | 3.675 | Upload queued while stopped, completed with one chunk after startup |
| Retrieval Redis | 6.608 | Correct uncached result during outage, then a verified cache hit |
| Extractor | 21.420 | Three failed attempts, explicit retry after restart, success on attempt four with one chunk |
| MinIO | 12.733 | Delete returned 202 and hid the document, one pending purge drained after restart |
| PostgreSQL | 5.675 | Liveness stayed 200, readiness returned 503 then 200, existing session and indexed data survived |

The recovery harness opens fresh HTTP connections across outages after an initial run encountered a closed keep-alive socket during cache restart. Clients may need to reconnect. The test uses a three-second purge loop and verifies the outbox, without an independent storage inventory. Service stops are graceful. Host crashes, volume loss, and disaster restore are outside these checks.

## Integration results

The TypeScript and web build succeeded. All four Node tests, seven extractor tests, four Python analysis tests and four Edge workflows passed. Edge exercised authentication, uploads, analysis and exports, analytics, chat history, citation navigation and mobile preview.

The initial live Ask request returned HTTP 500 after roughly three minutes under memory pressure with two local stacks running. The model logged a successful response. The exact cause of the API failure was not established. The API now allows 270 seconds for generation and reports model transport failures as 503. The rebuilt API passed OCR, corrupted PDF retries, hybrid retrieval, the expected 60-day answer, source page and chunk matching, and abstention. A repeat chat browser test passed in 35.5 seconds. These reruns used the already loaded model. A cold start under equivalent pressure remains unverified. Load and recovery measurements precede the generation deadline change.

## Reproduce from the repository root

Use Node 22, Docker Desktop with Compose supporting !override and Edge on Windows. The commands use a dedicated project, local mail and synthetic fixtures. Reserve ports 4109 and 8109. Building images can require downloads. Inference runs locally.

```powershell
npm ci
npm run build
npm test
$stack = @('compose','-p','docintel-phase9','-f','compose.yaml','-f','compose.phase9.yaml')
docker @stack build ai minio models api
docker @stack up -d --no-build --wait --wait-timeout 180
node tests/recovery.mjs
foreach ($n in 1,4,8) {
  docker @stack run --rm --no-deps -T -e USERS=$n k6
  if ($LASTEXITCODE) { throw "Load checks failed" }
}
$env:DOCINTEL_PHASE9='1'
Get-Content -Raw -Encoding utf8 tests/test_analysis.py | docker @stack exec -T models python -
docker @stack run --rm --no-deps -v ./tests/fixtures:/fixtures:ro ai python -m pytest -q -p no:cacheprovider
node tests/compose.mjs
npx playwright test tests/e2e --workers=1
Remove-Item Env:DOCINTEL_PHASE9
docker @stack stop
```

The first two image builds reuse development image tags for MinIO and extraction. Running development containers remain separate. The recovery script always targets docintel-phase9 and restarts each interrupted service in a finally block. If interrupted externally, rerun the up command. Stopping retains synthetic volumes. The scripts print results to the terminal and leave this recorded baseline intact.
