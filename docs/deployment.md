# Deploying and operating DocIntel

## First boot on a trusted machine

Use a Linux Docker engine with Compose v2, or Docker Desktop in Linux container mode. The application was exercised on Windows with 8 logical CPUs and 3.68 GiB available to Docker. Allow extra memory for cold generation, image builds and other containers. The build retrieves dependencies and model files. There is no remote inference fallback.

1. From the repository root, review [.env.example](../.env.example). For a throwaway local demo the defaults work. For persistent use copy the template to .env before creating volumes, replace default credentials and keep it out of version control.
2. Run the following commands.

```sh
docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 240
docker compose ps
curl -fsS http://localhost:4000/health/live
curl -fsS http://localhost:4000/health/ready
```

On Windows use curl.exe if PowerShell aliases curl. Liveness checks the API process and readiness probes PostgreSQL. Confirm the worker is running. It has no dedicated health probe. Submit one [example](../examples) to verify end-to-end ingestion.

3. Browse to [registration](http://localhost:4000/register) using localhost to match the configured origin. Retrieve the code from [Mailpit](http://localhost:8025). Upload the sample agreements and invoice together to seed the signed-in workspace. No shared account or default user password is needed.

## Configuration

| Variable | Effect |
| --- | --- |
| ORIGIN | Exact browser origin without trailing slash. HTTPS enables Secure refresh cookies. |
| JWT_SECRET | Random signing key of at least 32 bytes. Empty creates an ephemeral key and restarts invalidate sessions. |
| POSTGRES_PASSWORD | PostgreSQL initial password, also used by the API and worker. Editing this alone does not rotate existing database credentials. |
| STORAGE_SECRET | Local MinIO root password used by storage, API and worker. Rotate together. |
| SMTP_URL | Defaults to the internal mailpit service on port 1025. Verification and recovery depend on it. |
| CHUNK_SIZE, CHUNK_OVERLAP | Default 220 and 40 tokens. Overlap must be nonnegative and smaller than the window, which cannot exceed 254. Existing chunks stay unchanged. |
| CACHE_TTL_SECONDS | Rank lifetime from 1 to 3600 seconds, default 300. |

Do not paste rendered Compose configuration or credentials into issues. Model and extraction services join only the internal inference network. The API and worker also join the application network. Files and text stay on this host during analysis. SMTP carries account messages.

## Data and upgrades

PostgreSQL uses the data volume, MinIO uses objects and BullMQ Redis uses queue. The rank cache is disposable. PostgreSQL initializes [001_initial.sql](../packages/database/migrations/001_initial.sql) on a new data volume. The API runs [002_analytics.sql](../packages/database/migrations/002_analytics.sql) on startup. Check future schema changes explicitly. Rebuilding an image does not rerun initial SQL.

Before updating, pause submissions and check for unfinished work.

```sh
docker compose exec -T postgres psql -U docintel -c "select status,count(*) from document_versions group by status"
docker compose logs --tail 40 worker api
```

Wait for queued, processing and retrying jobs to settle. Investigate failed jobs. For a consistent offline snapshot, stop the project, back up the named data, objects and queue volumes as a set using your Docker host's volume backup tooling, and preserve configuration and image references separately. Encrypt the backup. Test restoration in an isolated project with separate volumes and ports. Verify sign-in, opening an existing original, a cited page and a new upload before relying on the backup.

Run the first-boot Compose command to update. Compare pre-update and post-update version counts before loading examples. For rollback, use the prior images and configuration with a compatible schema. Restore the matching volume snapshot in isolation if the schema changed incompatibly. Never use volume deletion as a routine restart. The normal stop and resume commands are `docker compose stop` and `docker compose start`.

## Production preparation

The supplied deployment targets a trusted local computer. The following changes require a separate reviewed configuration before exposing it to other users.

- Keep images and storage on the intended host. Terminate TLS at a reverse proxy forwarding to the loopback API. Set ORIGIN to the public HTTPS origin. Allow multipart overhead above 25 MiB and streaming responses for chat. Set timeouts to accommodate CPU inference. Review forwarded headers and rate limits.
- Pass NODE_ENV=production explicitly to the API container in an override. A host .env entry alone does not inject it. Supply unique secrets through the deployment environment. Use a private SMTP relay and remove the test mailbox and its Compose dependency. Replace application use of MinIO root credentials with a scoped account through a reviewed storage client change.
- Keep databases, Redis, extraction, object storage and inference private. Use encrypted host storage. Define retention and deletion policies for files, mail, audit events and backups. Test restores and monitor worker backlog, storage capacity, failed jobs and model latency. Review the MinIO and model licenses before redistribution.
- Run [CI checks](../.github/workflows/ci.yml) and [isolated recovery tests](benchmarks/phase9.md). Never run service interruption tests against a live installation. No public deployment or production restore was performed here.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Login returns 403 | Match the scheme, hostname and port to ORIGIN. Avoid switching between localhost and 127.0.0.1. |
| No verification message | Check the recipient in Mailpit. Requesting another code invalidates the earlier one. |
| Upload stays queued | Check worker, queue Redis and database logs. Inspect extraction and model health before retrying a failed version. |
| Slow first response | Qwen loads on first generation. Check Docker memory, avoid parallel generation and try semantic search to isolate retrieval. |
| Delete returns 202 | Access is removed. Follow the [cleanup procedure](../SECURITY.md) to verify the remaining object purge. |
| Redis rank cache unavailable | Search falls back to local computation. Check the cache service separately from queue Redis. |
