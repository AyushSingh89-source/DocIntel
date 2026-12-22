import { S3 } from "@aws-sdk/client-s3";
import { Router } from "express";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import { randomUUID, createHash } from "node:crypto";
import { extname } from "node:path";
import { z } from "zod";
import type { Query, Transaction } from "./app.js";

export async function storage(secretAccessKey: string) {
  const client = new S3({
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 3000,
      requestTimeout: 15000,
      throwOnRequestTimeout: true,
    },
    endpoint: "http://minio:9000",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: "docintel", secretAccessKey },
  });
  const Bucket = "documents";
  if (!(await client.listBuckets({})).Buckets?.some((b) => b.Name === Bucket))
    await client.createBucket({ Bucket });
  return {
    put: async (Key: string, Body: Buffer) =>
      client.putObject({ Bucket, Key, Body }).catch(() => {
        throw Object.assign(new Error("Storage unavailable"), { status: 503 });
      }),
    get: async (Key: string) =>
      Buffer.from(
        await (
          await client.getObject({ Bucket, Key }).catch(() => {
            throw Object.assign(new Error("Storage unavailable"), {
              status: 503,
            });
          })
        ).Body!.transformToByteArray(),
      ),
    remove: async (Key: string) => client.deleteObject({ Bucket, Key }),
  };
}
export type Store = Awaited<ReturnType<typeof storage>>;
async function identify(file: Express.Multer.File) {
  const ext = extname(file.originalname).slice(1).toLowerCase();
  const b = file.buffer;
  if (!b.length) return;
  if (ext === "txt") {
    try {
      if (
        !b.includes(0) &&
        new TextDecoder("utf8", { fatal: true }).decode(b).trim()
      )
        return "text/plain";
    } catch {}
    return;
  }
  if (!["pdf", "docx", "jpg", "jpeg", "png"].includes(ext)) return;
  const detected = await fileTypeFromBuffer(b).catch(() => undefined);
  if (!detected || detected.ext !== (ext === "jpeg" ? "jpg" : ext)) return;
  if (ext === "pdf" && !b.subarray(-1024).includes("%%EOF")) return;
  return detected.mime;
}
const upload = multer({
  limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 0 },
}).single("file");
const uuid = z.uuid();
const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]+$/);
export function library(q: Query, tx: Transaction, store: Store) {
  const router = Router({ mergeParams: true });
  router.use(async (req, r, next) => {
    const w = uuid.parse((req.params as Record<string, string>).wid);
    const [member] = await q(
      "select m.role from workspace_members m join workspaces w on w.id=m.workspace_id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id where m.workspace_id=$1 and m.user_id=$2",
      w,
      r.locals.uid,
    );
    if (!member) return r.sendStatus(404);
    if (member.role === "viewer" && req.method !== "GET")
      return r.sendStatus(403);
    r.locals.w = w;
    next();
  });
  const scope = "d.workspace_id=$1 and d.owner_id=$2 and d.deleted_at is null";
  router.get("/", async (req, r) => {
    const search = z.string().max(160).default("").parse(req.query.search);
    const offset = z.coerce
      .number()
      .int()
      .min(0)
      .max(1000000)
      .default(0)
      .parse(req.query.offset);
    const order =
      req.query.sort === "name" ? "d.title,d.id" : "d.created_at desc,d.id";
    r.json(
      await q(
        `select d.id,d.title,d.folder_id,v.status,v.id as version_id,v.version_number,v.size_bytes,v.mime_type,
 array(select tag_id from document_tags where document_id=d.id) tags,
 array(select collection_id from collection_documents where document_id=d.id) collections
 from documents d join document_versions v on v.id=d.current_version_id where ${scope}
 and strpos(lower(d.title),lower($3))>0 and ($4::uuid is null or d.folder_id=$4)
 and ($5::uuid is null or exists(select from document_tags where document_id=d.id and tag_id=$5))
 and ($6::uuid is null or exists(select from collection_documents where document_id=d.id and collection_id=$6))
 order by ${order} limit 25 offset $7`,
        r.locals.w,
        r.locals.uid,
        search,
        ...["folder", "tag", "collection"].map(
          (k) => uuid.optional().parse(req.query[k]) ?? null,
        ),
        offset,
      ),
    );
  });
  for (const table of ["folders", "tags", "collections"]) {
    router.get("/" + table, async (_, r) =>
      r.json(
        await q(
          "select id,name from " +
            table +
            " where workspace_id=$1 order by name",
          r.locals.w,
        ),
      ),
    );
    router.post("/" + table, async (req, r) => {
      const [item] = await q(
        "insert into " +
          table +
          "(workspace_id,name) values($1,$2) on conflict do nothing returning id,name",
        r.locals.w,
        label.parse(req.body?.name),
      );
      if (!item) return r.sendStatus(409);
      r.status(201).json(item);
    });
  }
  router.post(["/", "/:id/versions"], upload, async (req, r) => {
    const file = req.file;
    if (!file) return r.sendStatus(400);
    const mime = await identify(file);
    if (!mime) return r.sendStatus(415);
    const title = label.parse(file.originalname);
    const hash = createHash("sha256").update(file.buffer).digest("hex");
    const { w, uid } = r.locals;
    const key = randomUUID();
    const existing = uuid.optional().parse(req.params.id);
    const result = await tx(async (db) => {
      await db("select id from workspaces where id=$1 for update", w);
      if (
        !(
          await db(
            `select m.user_id from workspace_members m join workspaces w on w.id=m.workspace_id
       join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
       where m.workspace_id=$1 and m.user_id=$2 and m.role<>'viewer' for share of m,o`,
            w,
            uid,
          )
        ).length
      )
        return 403;
      if (
        existing &&
        !(
          await db(
            "select id from documents d where " +
              scope +
              " and id=$3 for update",
            w,
            uid,
            existing,
          )
        ).length
      )
        return 404;
      if (
        (
          await db(
            "select d.id from documents d join document_versions v on v.document_id=d.id where " +
              scope +
              " and v.sha256=$3",
            w,
            uid,
            hash,
          )
        ).length
      )
        return 409;
      const id = existing ?? randomUUID();
      if (!existing)
        await db(
          "insert into documents(id,workspace_id,owner_id,title) values($1,$2,$3,$4)",
          id,
          w,
          uid,
          title,
        );
      await store.put(key, file.buffer);
      const [version] = await db(
        "insert into document_versions(workspace_id,document_id,version_number,storage_key,sha256,mime_type,size_bytes) select $1,$2,coalesce(max(version_number),0)+1,$3,$4,$5,$6 from document_versions where document_id=$2 returning id,version_number",
        w,
        id,
        key,
        hash,
        mime,
        file.size,
      );
      await db(
        "update documents set current_version_id=$1 where id=$2",
        version.id,
        id,
      );
      await db(
        "insert into outbox_events(workspace_id,event_type,payload) values($1,'ingest',$2)",
        w,
        JSON.stringify({ versionId: version.id }),
      );
      await db(
        "insert into audit_logs(workspace_id,user_id,action,resource_type,resource_id) values($1,$2,'version.upload','document_version',$3)",
        w,
        uid,
        version.id,
      );
      return { id, version };
    });
    if (typeof result === "number") return r.sendStatus(result);
    r.status(201).json(result);
  });
  router.patch("/:id", async (req, r) => {
    const { w, uid } = r.locals,
      id = uuid.parse(req.params.id);
    const b = z
      .object({
        title: label,
        folder: uuid.nullable(),
        tags: z.array(uuid).max(50),
        collections: z.array(uuid).max(50),
      })
      .parse(req.body);
    const changed = await tx(async (db) => {
      if (
        !(
          await db(
            "update documents d set title=$4,folder_id=$5 where " +
              scope +
              " and id=$3 returning id",
            w,
            uid,
            id,
            b.title,
            b.folder,
          )
        ).length
      )
        return false;
      for (const [table, column, ids] of [
        ["document_tags", "tag_id", b.tags],
        ["collection_documents", "collection_id", b.collections],
      ] as const) {
        await db("delete from " + table + " where document_id=$1", id);
        for (const value of new Set(ids))
          await db(
            "insert into " +
              table +
              "(workspace_id,document_id," +
              column +
              ") values($1,$2,$3)",
            w,
            id,
            value,
          );
      }
      return true;
    });
    r.sendStatus(changed ? 204 : 404);
  });
  const versions =
    " from document_versions v join documents d on d.id=v.document_id where " +
    scope +
    " and d.id=$3";
  router.get("/:id/versions", async (req, r) => {
    const rows = await q(
      "select v.id,v.version_number,v.size_bytes,v.status,v.mime_type" +
        versions +
        " order by version_number desc",
      r.locals.w,
      r.locals.uid,
      uuid.parse(req.params.id),
    );
    if (!rows.length) return r.sendStatus(404);
    r.json(rows);
  });
  router.get("/:id/versions/:version/pages", async (req, r) => {
    const rows = await q(
      "select p.page_number,p.extracted_text,p.extraction_method from document_pages p where p.version_id in (select v.id" +
        versions +
        " and v.id=$4) order by p.page_number",
      r.locals.w,
      r.locals.uid,
      uuid.parse(req.params.id),
      uuid.parse(req.params.version),
    );
    if (!rows.length) return r.sendStatus(404);
    r.json(rows);
  });
  router.post("/:id/versions/:version/retry", async (req, r) => {
    const id = uuid.parse(req.params.version);
    const retried = await tx(async (db) => {
      if (
        !(
          await db(
            "update document_versions set status='queued' where status='failed' and id in (select v.id" +
              versions +
              " and v.id=$4) returning id",
            r.locals.w,
            r.locals.uid,
            uuid.parse(req.params.id),
            id,
          )
        ).length
      )
        return false;
      await db(
        "delete from outbox_events where event_type='ingest' and payload->>'versionId'=$1",
        id,
      );
      await db(
        "insert into outbox_events(workspace_id,event_type,payload) values($1,'ingest',$2)",
        r.locals.w,
        JSON.stringify({ versionId: id }),
      );
      return true;
    });
    r.sendStatus(retried ? 202 : 404);
  });
  router.get("/:id/versions/:version", async (req, r) => {
    const [v] = await q(
      "select d.title,v.storage_key,v.mime_type" + versions + " and v.id=$4",
      r.locals.w,
      r.locals.uid,
      uuid.parse(req.params.id),
      uuid.parse(req.params.version),
    );
    if (!v) return r.sendStatus(404);
    r.attachment(v.title)
      .type(v.mime_type)
      .send(await store.get(v.storage_key));
  });
  router.delete("/:id", async (req, r) => {
    const { w, uid } = r.locals,
      id = uuid.parse(req.params.id);
    const keys = await tx(async (db) => {
      if (
        !(
          await db(
            "update documents d set deleted_at=now() where " +
              scope +
              " and id=$3 returning id",
            w,
            uid,
            id,
          )
        ).length
      )
        return;
      const rows = await db(
        "select id,storage_key from document_versions where document_id=$1",
        id,
      );
      for (const row of rows) {
        await db(
          "delete from outbox_events where workspace_id=$1 and event_type='ingest' and payload->>'versionId'=$2",
          w,
          row.id,
        );
        await db(
          "insert into outbox_events(workspace_id,event_type,payload) values($1,'purge',$2)",
          w,
          JSON.stringify({ key: row.storage_key }),
        );
      }
      await db(
        `delete from conversations where id in (select cd.conversation_id from conversation_documents cd join document_versions v on v.id=cd.version_id where v.document_id=$1)`,
        id,
      );
      await db(
        "delete from analysis_runs where id in (select s.analysis_id from analysis_sources s join document_versions v on v.id=s.version_id where v.document_id=$1)",
        id,
      );
      await db("delete from documents where id=$1", id);
      await db(
        "insert into audit_logs(workspace_id,user_id,action,resource_type,resource_id) values($1,$2,'document.delete','document',$3)",
        w,
        uid,
        id,
      );
      return rows;
    });
    if (!keys) return r.sendStatus(404);
    try {
      for (const row of keys) await purge(q, store, row.storage_key);
    } catch {
      return r.status(202).json({ cleanup: "pending" });
    }
    r.sendStatus(204);
  });
  return router;
}
export async function purge(q: Query, store: Store, key: string) {
  await store.remove(key);
  await q(
    "delete from outbox_events where event_type='purge' and payload->>'key'=$1",
    key,
  );
}
