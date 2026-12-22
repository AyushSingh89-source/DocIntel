import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import request from "supertest";
import { createApp } from "../apps/api/src/app.ts";
test("verification, tenant isolation, rotation, replay, reset and logout", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await db.exec(
    await readFile("packages/database/migrations/001_initial.sql", "utf8"),
  );
  const query =
    (c) =>
    async (s, ...args) =>
      (await c.query(s, args)).rows;
  const origin = "http://localhost:4000";
  await db.exec(
    await readFile("packages/database/migrations/002_analytics.sql", "utf8"),
  );
  const ranks = new Map();
  let offline = false;
  let code;
  const objects = new Map();
  const api = request(
    createApp(
      query(db),
      (fn) => db.transaction((c) => fn(query(c))),
      new Uint8Array(32),
      origin,
      async (_, __, value) => {
        code = value;
      },
      {
        put: async (k, v) => objects.set(k, v),
        get: async (k) => objects.get(k),
        remove: async (k) => objects.delete(k),
      },
      {
        get: async (key) => {
          if (offline) throw Error("offline");
          return ranks.get(key) ?? null;
        },
        put: async (k, v) => {
          ranks.set(k, v);
        },
      },
    ),
  );
  const post = (route, b = {}) =>
    api
      .post("/api/v1/auth/" + route)
      .set("Origin", origin)
      .send(b);
  const get = (route, access) =>
    api.get("/api/v1/" + route).set("Authorization", "Bearer " + access);
  const password = "test fixture only";
  const account = { name: "A", email: "a@example.test", password };
  await api.post("/api/v1/auth/login").send(account).expect(403);
  await post("login", account)
    .set("Origin", "https://other.example")
    .expect(403);
  await post("login", account).set("Content-Encoding", "gzip").expect(415);
  await post("login", { name: "a".repeat(200000) }).expect(413);
  async function register(body) {
    await post("register", body).expect(202);
    await post("login", body).expect(401);
    await post("verify-email", { token: code }).expect(204);
    await post("verify-email", { token: code }).expect(400);
    return post("login", body).expect(200);
  }
  const a = await register(account),
    b = await register({ ...account, email: "b@example.test" });
  const spaces = async (res) =>
    (await get("workspaces", res.body.accessToken).expect(200)).body;
  const first = await spaces(a),
    second = await spaces(b);
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  const stats = "workspaces/" + first[0].id + "/analytics";
  await get(stats, b.body.accessToken).expect(404);
  await get(stats + "?days=2", a.body.accessToken).expect(400);
  const empty = (await get(stats, a.body.accessToken).expect(200)).body;
  assert.equal(empty.documents, 0);
  assert.equal(empty.hits, 0);
  const root = "/api/v1/workspaces/" + first[0].id + "/documents";
  const call = (method, path = "", user = a) =>
    api[method](root + path)
      .set("Origin", origin)
      .set("Authorization", "Bearer " + user.body.accessToken);
  const upload = (content, path = "", file = "notes.txt") =>
    call("post", path).attach("file", Buffer.from(content), file);
  await upload("invalid", "", "bad.pdf").expect(415);
  const created = (await upload("first").expect(201)).body;
  await upload("first").expect(409);
  const path = "/" + created.id;
  await upload("second", path + "/versions").expect(201);
  const download = path + "/versions/" + created.version.id;
  await query(db)(
    "update document_versions set status='completed' where id=$1",
    created.version.id,
  );
  for (const route of ["ask", "search", "conversations"]) {
    await api
      .post("/api/v1/workspaces/" + first[0].id + "/" + route)
      .set("Origin", origin)
      .set("Authorization", "Bearer " + b.body.accessToken)
      .send({ versions: [created.version.id], question: "Which file?" })
      .expect(404);
  }
  await call("get", download, b).expect(404);
  await call("delete", path, b).expect(404);
  await call("get", download).expect(200, "first");
  const embedding = Array(384).fill(1);
  await query(db)(
    "insert into document_chunks(workspace_id,version_id,chunk_index,content,embedding,embedding_model,page_start) values($1,$2,0,'first',$3,'fixture',1)",
    first[0].id,
    created.version.id,
    JSON.stringify(embedding),
  );
  const questions = [];
  const inference = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/embed")) {
      questions.push(JSON.parse(options.body).text);
      return Response.json(embedding);
    }
    return Response.json({ answer: "first" });
  });
  const chat = "workspaces/" + first[0].id + "/conversations";
  const send = async (question, conversation) => {
    const response = await api
      .post("/api/v1/" + chat)
      .set("Origin", origin)
      .set("Authorization", "Bearer " + a.body.accessToken)
      .send({ versions: [created.version.id], question, conversation })
      .expect(200);
    const events = response.text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(events.find((e) => e.delta)?.delta, "first");
    return events.at(-1).thread;
  };
  const saved = await send("Which file?");
  assert.equal(saved.messages[1].sources[0].version, created.version.id);
  const followup = await send("What about it?", saved.id);
  assert.equal(followup.messages.length, 4);
  assert.match(questions[1], /Which file/);
  const search = () =>
    api
      .post("/api/v1/workspaces/" + first[0].id + "/search")
      .set("Origin", origin)
      .set("Authorization", "Bearer " + a.body.accessToken)
      .send({ versions: [created.version.id], question: "Which file?" });
  const cached = await search().expect(200).expect("X-DocIntel-Cache", "HIT");
  assert.equal(cached.body[0].content, "first");
  assert.ok(!JSON.stringify([...ranks]).includes("first"));
  const changeRole = (role) =>
    query(db)(
      "update workspace_members set role=$1 where workspace_id=$2",
      role,
      first[0].id,
    );
  await changeRole("viewer");
  await upload("blocked").expect(403);
  await call("delete", path).expect(403);
  await call("get", download).expect(200);
  await changeRole("owner");
  await query(db)(
    "update workspaces set permission_revision=permission_revision+1 where id=$1",
    first[0].id,
  );
  await search().expect(200).expect("X-DocIntel-Cache", "MISS");
  offline = true;
  await search().expect(200).expect("X-DocIntel-Cache", "UNAVAILABLE");
  offline = false;
  await search()
    .set("Cache-Control", "no-cache")
    .expect(200)
    .expect("X-DocIntel-Cache", "BYPASS");
  const usage = (await get(stats, a.body.accessToken).expect(200)).body;
  assert.equal(usage.hits, 1);
  assert.equal(usage.misses, 3);
  assert.equal(usage.documents, 1);
  assert.equal(usage.answers, 2);
  assert.equal(
    usage.metrics.find((m) => m.operation === "retrieval").requests,
    6,
  );
  inference.mock.mockImplementation(async () => {
    throw new Error("Fixture model offline");
  });
  await search().set("Cache-Control", "no-cache").expect(503);
  inference.mock.restore();
  const analysisPath = "workspaces/" + first[0].id + "/analysis";
  const analyze = (user, versions = [created.version.id]) =>
    api
      .post("/api/v1/" + analysisPath)
      .set("Origin", origin)
      .set("Authorization", "Bearer " + user.body.accessToken)
      .send({ mode: "extract", versions });
  await analyze(b).expect(404);
  await analyze(a, [created.version.id, created.version.id]).expect(400);
  await query(db)(
    "insert into document_pages(workspace_id,version_id,page_number,extracted_text,extraction_method) values($1,$2,1,'=1+2','utf8')",
    first[0].id,
    created.version.id,
  );
  const local = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "http://models:8001/analysis");
    return Response.json({
      sampled: false,
      rows: [
        {
          label: "Table row",
          value: "=1+2",
          sources: [{ index: 0, quote: "=1+2" }],
        },
      ],
    });
  });
  const report = (await analyze(a).expect(201)).body;
  local.mock.restore();
  const savedPath = analysisPath + "/" + report.id;
  await get(analysisPath, b.body.accessToken).expect(200, []);
  for (const format of ["", "?format=csv", "?format=json"])
    await get(savedPath + format, b.body.accessToken).expect(404);
  const exportCsv = await get(
    savedPath + "?format=csv",
    a.body.accessToken,
  ).expect(200);
  assert.match(exportCsv.text, /"'=1\+2"/);
  await query(db)(
    "update document_versions set status='failed' where id=$1",
    created.version.id,
  );
  await get(savedPath + "?format=json", a.body.accessToken).expect(404);
  await get(analysisPath, a.body.accessToken).expect(200, []);
  await query(db)(
    "update document_versions set status='completed' where id=$1",
    created.version.id,
  );
  await get(chat + "/" + saved.id, b.body.accessToken).expect(404);
  await get(chat, b.body.accessToken).expect(200, []);
  await get(chat + "/" + saved.id, a.body.accessToken).expect(200);
  const add = async (kind) =>
    (
      await call("post", "/" + kind)
        .send({ name: "Work" })
        .expect(201)
    ).body.id;
  const folder = await add("folders"),
    tag = await add("tags"),
    collection = await add("collections");
  await call("patch", path)
    .send({ title: "Plan.txt", folder, tags: [tag], collections: [collection] })
    .expect(204);
  const result = await call(
    "get",
    "?search=plan&folder=" +
      folder +
      "&tag=" +
      tag +
      "&collection=" +
      collection,
  ).expect(200);
  assert.equal(result.body[0].version_number, 2);
  await call("delete", path).expect(204);
  await search().expect(404);
  assert.equal(
    (await query(db)("select id from analysis_runs where id=$1", report.id))
      .length,
    0,
  );
  await get(chat + "/" + saved.id, a.body.accessToken).expect(404);
  assert.equal(objects.size, 0);
  await call("get", download).expect(404).expect("Cache-Control", "no-store");
  let limited;
  for (let i = 0; i <= 20; i++) {
    limited = await call("post").send({});
    if (limited.status === 429) break;
    assert.equal(limited.status, 400);
  }
  assert.equal(limited.status, 429);
  await call("get").expect(200);
  await api
    .post("/api/v1/workspaces/" + second[0].id + "/documents")
    .set("Origin", origin)
    .set("Authorization", "Bearer " + b.body.accessToken)
    .send({})
    .expect(400);
  assert.notEqual(first[0].id, second[0].id);
  await get("admin/users", a.body.accessToken).expect(403);
  const refresh = () =>
    post("refresh").set("Cookie", a.headers["set-cookie"][0].split(";")[0]);
  const rotated = await refresh().expect(200);
  await refresh().expect(401);
  await get("workspaces", rotated.body.accessToken).expect(401);
  const login = await post("login", account).expect(200);
  await post("forgot-password", account).expect(202);
  const stale = code;
  await post("forgot-password", account).expect(202);
  await post("reset-password", { token: stale, password }).expect(400);
  account.password += " new";
  await post("reset-password", {
    token: code,
    password: account.password,
  }).expect(204);
  await get("workspaces", login.body.accessToken).expect(401);
  await post("reset-password", { token: code, password }).expect(400);
  const actions = (
    await query(db)("select distinct action from audit_logs")
  ).map((row) => row.action);
  for (const action of [
    "session.created",
    "session.refresh_reuse",
    "version.upload",
    "document.delete",
  ])
    assert.ok(actions.includes(action), action);
  const next = await post("login", account).expect(200);
  await post("logout-all")
    .set("Authorization", "Bearer " + next.body.accessToken)
    .expect(204);
  await get("workspaces", next.body.accessToken).expect(401);
  await spaces(b);
  const session = (await get("auth/sessions", b.body.accessToken).expect(200))
    .body[0];
  await api
    .delete("/api/v1/auth/sessions/" + session.id)
    .set("Origin", origin)
    .set("Authorization", "Bearer " + b.body.accessToken)
    .expect(204);
  await get("workspaces", b.body.accessToken).expect(401);
  let status;
  for (let i = 0; i < 31 && status !== 429; i++)
    status = (await post("login", {})).status;
  assert.equal(status, 429);
});
