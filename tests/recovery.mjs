import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
process.env.DOCINTEL_PHASE9 = "1";
const { origin, workspace, headers, upload, status } =
  await import("./local-stack.mjs");
headers.Connection = "close";
const root = origin + "/api/v1/workspaces/" + workspace;
function compose(...args) {
  return execFileSync(
    "docker",
    [
      "compose",
      "-p",
      "docintel-phase9",
      "-f",
      "compose.yaml",
      "-f",
      "compose.phase9.yaml",
      ...args,
    ],
    { timeout: 120000, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  ).trim();
}
const sql = (q) =>
  compose("exec", "-T", "postgres", "psql", "-U", "docintel", "-Atc", q);
const results = {};
async function outage(service, during, after) {
  let start;
  try {
    compose("stop", "-t", "10", service);
    await during();
  } finally {
    start = Date.now();
    compose("start", "--wait", service);
  }
  await after();
  results[service] = Date.now() - start;
  console.log(service, results[service]);
}
async function eventually(test) {
  for (let i = 0; i < 30; i++) {
    if (await test()) return;
    await wait(1000);
  }
  assert.fail("Recovery timed out");
}
let url, second;
const id = (u) => u.split("/").at(-1);
function indexed(u) {
  assert.equal(
    sql(
      "select count(*) from document_chunks where version_id='" + id(u) + "'",
    ),
    "1",
  );
}
await outage(
  "worker",
  async () => {
    url = await upload("notice.txt", "The notice period is 60 days.");
    await status(url, "queued");
  },
  async () => {
    await status(url, "completed");
    indexed(url);
  },
);
async function search() {
  const r = await fetch(root + "/search", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      question: "What is the notice period?",
      versions: [id(url)],
    }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json())[0].version_id, id(url));
  return r.headers.get("x-docintel-cache");
}
await outage(
  "cache",
  async () => assert.equal(await search(), "UNAVAILABLE"),
  () => eventually(async () => (await search()) === "HIT"),
);
await outage(
  "ai",
  async () => {
    second = await upload("terms.txt", "Payment is due within thirty days.");
    await status(second, "failed");
  },
  async () => {
    assert.equal(
      (await fetch(second + "/retry", { method: "POST", headers })).status,
      202,
    );
    await status(second, "completed");
    indexed(second);
    assert.equal(
      sql(
        "select attempts from processing_jobs where version_id='" +
          id(second) +
          "'",
      ),
      "4",
    );
  },
);
const pending = () =>
  sql(
    "select count(*) from outbox_events where event_type='purge' and workspace_id='" +
      workspace +
      "'",
  );
await outage(
  "minio",
  async () => {
    assert.equal(
      (await fetch(url.split("/versions/")[0], { method: "DELETE", headers }))
        .status,
      202,
    );
    assert.equal(pending(), "1");
    assert.equal(
      (await (await fetch(root + "/documents", { headers })).json()).length,
      1,
    );
  },
  () => eventually(() => pending() === "0"),
);
await outage(
  "postgres",
  async () => {
    assert.equal((await fetch(origin + "/health/live")).status, 200);
    assert.equal((await fetch(origin + "/health/ready")).status, 503);
  },
  async () => {
    assert.equal((await fetch(origin + "/health/ready")).status, 200);
    assert.equal((await fetch(root + "/documents", { headers })).status, 200);
    indexed(second);
  },
);
console.log("RECOVERY", JSON.stringify(results));
