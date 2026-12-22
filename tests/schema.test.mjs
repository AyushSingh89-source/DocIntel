import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

test("fresh migration, tenant boundaries and retrieval indexes", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await db.exec(
    await readFile("packages/database/migrations/001_initial.sql", "utf8"),
  );
  const query = async (sql, ...args) => (await db.query(sql, args)).rows;
  const add = async (sql, ...args) =>
    (await query(sql + " returning id", ...args))[0].id;
  assert.equal(
    (await query("select * from pg_tables where schemaname='public'")).length,
    29,
  );
  const user = await add(
    "insert into users(email,name,password_hash) values('a@example.test','A','fixture')",
  );
  const org = await add(
    "insert into organizations(name,slug,owner_id) values('Test','test',$1)",
    user,
  );
  await query(
    "insert into organization_members(organization_id,user_id,role) values($1,$2,'owner')",
    org,
    user,
  );
  const space = () =>
    add(
      "insert into workspaces(organization_id,name,created_by) values($1,'Test',$2)",
      org,
      user,
    );
  const a = await space(),
    b = await space();
  const folder = await add(
    "insert into folders(workspace_id,name) values($1,'Private')",
    a,
  );
  const doc = (workspace, folderId = null) =>
    add(
      "insert into documents(workspace_id,owner_id,title,folder_id) values($1,$2,'Test',$3)",
      workspace,
      user,
      folderId,
    );
  await assert.rejects(doc(b, folder), { code: "23503" });
  const first = await doc(a, folder),
    second = await doc(a);
  const version = await add(
    "insert into document_versions(workspace_id,document_id,version_number,storage_key,sha256,mime_type,size_bytes) values($1,$2,1,'key',repeat('a',64),'text/plain',10)",
    a,
    first,
  );
  await assert.rejects(
    query(
      "update documents set current_version_id=$1 where id=$2",
      version,
      second,
    ),
    { code: "23503" },
  );
  await query(
    "update documents set current_version_id=$1 where id=$2",
    version,
    first,
  );
  const vec = JSON.stringify(Array(384).fill(1));
  await query(
    "insert into document_chunks(workspace_id,version_id,chunk_index,content,embedding,embedding_model) values($1,$2,0,'payment terms',$3,'fixture')",
    a,
    version,
    vec,
  );
  assert.equal(
    (
      await query(
        "select content from document_chunks where search_vector @@ plainto_tsquery('english','payment') order by embedding <=> $1 limit 1",
        vec,
      )
    )[0].content,
    "payment terms",
  );
  await query("delete from documents where id=$1", first);
  assert.equal((await query("select * from document_chunks")).length, 0);
});
