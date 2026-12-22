# DocIntel security and recovery

## Local boundary

Treat the default Compose project as a single-machine development deployment. API and Mailpit ports bind to loopback. Anyone with access to Mailpit can read verification and reset codes. Keep the inbox private. The extraction and model containers only join the internal inference network. The API and worker bridge the application and inference networks. Model downloads happen during the build. OCR, embeddings, analysis and generation run on this machine.

The API, worker, extractor and model service drop Linux capabilities, disable privilege escalation and use read-only root filesystems with bounded temporary storage. PostgreSQL, MinIO and the queue retain data on local volumes. Protect the host account, Docker daemon, backups and disk. The application does not encrypt these volumes itself.

## Access controls

- State-changing API calls require the configured origin. API responses set Cache-Control to no-store. JSON bodies are limited to 16 KiB with compression disabled. Multipart uploads allow one file up to 25 MiB, with file format checks.
- Verification and reset codes expire after 30 minutes. A new code supersedes previous codes of the same type. Password changes revoke sessions. Audit records include session creation, refresh-token reuse, version uploads and document deletion.
- Authentication routes share 30 requests per minute per IP. Upload, Ask, chat and analysis submissions share 20 per minute per user. Analysis has an additional IP limit. Limits are in memory per API process and reset when it restarts.
- Development uses a random signing key when JWT_SECRET is unset, so API restarts can require signing in again. For a persistent installation provide an independent random signing secret of at least 32 bytes. Keep credentials out of Git and logs.
- The default Compose file is for local development. A production configuration needs NODE_ENV=production in the API container, an HTTPS origin, private SMTP, unique database and storage credentials, and a persistent JWT secret. The startup guard rejects several development defaults. Review proxy trust, distributed limits, transport security, backup restoration and isolation separately before external exposure.

## Operating after failures

Check /health/live for the HTTP process and /health/ready for database connectivity. Readiness alone does not establish storage, queue or model availability.

- Restore a stopped worker or queue before resubmitting uploads. The application stores ingestion events in PostgreSQL and uses event IDs as BullMQ job IDs. The worker revisits unpublished or stale events. Queue Redis uses append-only persistence with one-second fsync and a named volume. Before updating an older development stack, let active jobs finish. An older anonymous Redis volume is not automatically migrated.
- If extraction exhausts three attempts, restore the dependency and retry the failed version. Check processing status before repeating a request after a connection failure.
- During a retrieval cache outage, search recomputes locally. The response header X-DocIntel-Cache records UNAVAILABLE. Repeated searches should return HIT after recovery.
- A delete returning 202 means access was removed and object cleanup is pending. Restore MinIO and monitor outstanding purge events. The API retries every 60 seconds by default. Repeated failures require checking storage health and credentials. Never clear pending events to silence an alert.

```sql
select event_type, count(*) as outstanding, max(attempts) as max_attempts
from outbox_events where event_type = 'purge' group by event_type;
```

See [local verification and limitations](docs/benchmarks/phase9.md). These checks do not constitute an independent security audit.
