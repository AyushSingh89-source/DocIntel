import { model } from "./retrieval.js";
import { Queue, Worker } from "bullmq";
import pg from "pg";
import { createHash } from "node:crypto";
import { storage } from "./library.js";
const pool = new pg.Pool({
  connectionTimeoutMillis: 5000,
  statement_timeout: 60000,
});
pool.on("error", (e) =>
  console.error(
    JSON.stringify({ event: "worker_db_disconnected", name: e.name }),
  ),
);
const store = await storage(process.env.STORAGE_SECRET!);
const connection = { host: "redis", port: 6379 };
const queue = new Queue("ingest", { connection });
queue.on("error", (e) =>
  console.error(JSON.stringify({ event: "queue_connection", name: e.name })),
);
const worker = new Worker(
  "ingest",
  async (job) => {
    const id = job.data.versionId;
    const {
      rows: [v],
    } = await pool.query(
      "update document_versions set status='processing' where id=$1 and status<>'completed' returning workspace_id,storage_key,sha256,mime_type",
      [id],
    );
    if (!v) return;
    try {
      await pool.query(
        `insert into processing_jobs(version_id,workspace_id,job_type,status,attempts,progress,started_at)
 values($1,$2,'extract','processing',1,10,now()) on conflict(version_id,job_type) do update set status='processing',attempts=processing_jobs.attempts+1,progress=10,error_code=null,started_at=now()`,
        [id, v.workspace_id],
      );
      const bytes = await store.get(v.storage_key);
      if (createHash("sha256").update(bytes).digest("hex") !== v.sha256)
        throw Error("INTEGRITY");
      const response = await fetch("http://ai:8000/extract", {
        method: "POST",
        headers: { "Content-Type": v.mime_type },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(300000),
      });
      if (!response.ok) throw Error("EXTRACTION_" + response.status);
      const pages = (await response.json()) as {
        number: number;
        text: string;
        method: string;
      }[];
      await pool.query(
        "update processing_jobs set progress=50 where version_id=$1",
        [id],
      );
      const chunks = await model<
        {
          text: string;
          page: number;
          start: number;
          end: number;
          vector: number[];
        }[]
      >("chunks", pages);
      if (!chunks.length) throw Error("NO_CHUNKS");
      const db = await pool.connect();
      try {
        await db.query("begin");
        const current = await db.query(
          "select id from document_versions where id=$1 and status='processing' for update",
          [id],
        );
        if (current.rowCount) {
          await db.query("delete from document_chunks where version_id=$1", [
            id,
          ]);
          await db.query(
            `insert into document_chunks(workspace_id,version_id,chunk_index,content,embedding,embedding_model,page_start,page_end,start_offset,end_offset)
          select $1,$2,ordinality-1,item->>'text',(item->>'vector')::vector,'MiniLM-L6-v2-q8',(item->>'page')::int,(item->>'page')::int,(item->>'start')::int,(item->>'end')::int
          from jsonb_array_elements($3::jsonb) with ordinality as t(item,ordinality)`,
            [v.workspace_id, id, JSON.stringify(chunks)],
          );
          await db.query("delete from document_pages where version_id=$1", [
            id,
          ]);
          for (const p of pages)
            await db.query(
              "insert into document_pages(workspace_id,version_id,page_number,extracted_text,extraction_method) values($1,$2,$3,$4,$5)",
              [v.workspace_id, id, p.number, p.text, p.method],
            );
          await db.query(
            "update processing_jobs set status='completed',progress=100,completed_at=now() where version_id=$1",
            [id],
          );
          await db.query(
            "update document_versions set status='completed' where id=$1",
            [id],
          );
        }
        await db.query("commit");
      } catch (e) {
        await db.query("rollback");
        throw e;
      } finally {
        db.release();
      }
    } catch (error) {
      const status = job.attemptsMade >= 2 ? "failed" : "retrying";
      await pool.query(
        "update document_versions set status=$2 where id=$1 and status='processing'",
        [id, status],
      );
      await pool.query(
        "update processing_jobs set status=$2,error_code=$3 where version_id=$1 and status='processing'",
        [
          id,
          status,
          error instanceof Error ? error.message.slice(0, 80) : "UNKNOWN",
        ],
      );
      throw error;
    }
  },
  { connection, concurrency: 2 },
);
worker.on("failed", (job, error) =>
  console.error(
    JSON.stringify({
      id: job?.id,
      attempt: job?.attemptsMade,
      error: error.message,
    }),
  ),
);
worker.on("error", (e) => console.error(e.message));
let publishing = false;
async function publish() {
  if (publishing) return;
  publishing = true;
  try {
    const { rows } =
      await pool.query(`select e.id,e.payload from outbox_events e join document_versions v on v.id::text=e.payload->>'versionId'
 where e.event_type='ingest' and v.status in ('queued','processing','retrying')
 and (e.published_at is null or e.published_at<now()-interval '30 seconds') order by e.published_at nulls first,e.created_at limit 25`);
    for (const event of rows) {
      const existing = await queue.getJob(event.id);
      if (existing && (await existing.isFailed())) {
        // Redis recorded terminal failure while the database could not persist it.
        await pool.query(
          "update document_versions set status='failed' where id=$1 and status in ('processing','retrying','queued')",
          [event.payload.versionId],
        );
        await pool.query(
          "update processing_jobs set status='failed',error_code='QUEUE_FAILURE' where version_id=$1 and status in ('processing','retrying')",
          [event.payload.versionId],
        );
        continue;
      }
      if (!existing)
        await queue.add("extract", event.payload, {
          jobId: event.id,
          attempts: 3,
          backoff: { type: "exponential", delay: 2000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        });
      await pool.query(
        "update outbox_events set published_at=now(),attempts=attempts+1 where id=$1",
        [event.id],
      );
    }
  } catch (e) {
    console.error((e as Error).message);
  } finally {
    publishing = false;
  }
}
await pool.query(`with pending as (
 update document_versions v set status='queued' where v.status='completed' and not exists(select from document_chunks c where c.version_id=v.id) returning v.id,v.workspace_id)
 insert into outbox_events(workspace_id,event_type,payload) select workspace_id,'ingest',jsonb_build_object('versionId',id) from pending`);
const timer = setInterval(publish, 1500);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    clearInterval(timer);
    await worker.close();
    await queue.close();
    await pool.end();
  });
