import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { origin, workspace, headers, upload, status } from "../local-stack.mjs";
const cases = [
  ["Notice period is 60 days.", "What is the notice period?", "60 days"],
  [
    "An annual travel allowance of USD 950 is available to each employee.",
    "How much can staff spend on trips each year?",
    "950",
  ],
  [
    "The contract renewal date is April 17, 2028.",
    "When is the agreement renewed?",
    "April 17",
  ],
  [
    "The library closes at 7 PM on Saturdays.",
    "What time does the library close on Saturday?",
    "7 PM",
  ],
  [
    "Invoices are payable within 30 days of receipt.",
    "How long do customers have to pay invoices?",
    "30 days",
  ],
  [
    "The operations team is headquartered in Pune.",
    "Where is the operations team based?",
    "Pune",
  ],
];
const root = origin + "/api/v1/workspaces/" + workspace;
const start = performance.now();
const urls = [];
for (const [i, [text]] of cases.entries())
  urls.push(await upload("fixture-" + i + ".txt", text));
await Promise.all(urls.map((url) => status(url, "completed")));
const ingestionMs = performance.now() - start;
const versions = urls.map((u) => u.split("/").at(-1));
const results = {
  date: new Date().toISOString(),
  runtime: process.version,
  cases,
  ingestionMs,
  rounds: [],
  ranks: [],
};
const ranked = [];
async function search(i, bypass = false, route = "search") {
  const t = performance.now();
  const res = await fetch(root + "/" + route, {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json",
      ...(bypass ? { "Cache-Control": "no-cache" } : {}),
    },
    body: JSON.stringify({ question: cases[i][1], versions, topK: 5 }),
  });
  const data = await res.json();
  const ms = performance.now() - t;
  assert.equal(res.status, 200);
  const cache = res.headers.get("x-docintel-cache");
  const retrieval = Number(res.headers.get("server-timing")?.split("=")[1]);
  assert.ok(Number.isFinite(retrieval));
  if (route === "ask") return { data, ms };
  const ids = data.map((r) => r.id);
  if (ranked[i]) assert.deepEqual(ids, ranked[i]);
  else {
    ranked[i] = ids;
    const rank =
      data.findIndex(
        (r) => r.version_id === versions[i] && r.content.includes(cases[i][2]),
      ) + 1;
    results.ranks.push(rank);
  }
  return { ms, retrieval, cache };
}
for (let i = 0; i < cases.length; i++)
  assert.equal((await search(i)).cache, "MISS");
function distribution(values) {
  const ordered = [...values].sort((a, b) => a - b);
  return Object.fromEntries(
    [50, 95, 99].map((p) => [
      "p" + p,
      ordered[Math.ceil((ordered.length * p) / 100) - 1],
    ]),
  );
}
async function run(concurrency, bypass) {
  const samples = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < 120) {
        const sample = await search(next++ % cases.length, bypass);
        assert.equal(sample.cache, bypass ? "BYPASS" : "HIT");
        samples.push(sample);
      }
    }),
  );
  const elapsed = performance.now() - started;
  const round = {
    concurrency,
    bypass,
    requests: samples.length,
    requestsPerSecond: (samples.length * 1000) / elapsed,
    httpMs: distribution(samples.map((s) => s.ms)),
    retrievalMs: distribution(samples.map((s) => s.retrieval)),
    samples,
  };
  results.rounds.push(round);
  console.log(JSON.stringify({ ...round, samples: undefined }));
}
for (const concurrency of [1, 4])
  for (const bypass of concurrency === 1 ? [true, false] : [false, true])
    await run(concurrency, bypass);
await wait(750);
const analytics = await fetch(root + "/analytics?days=1", { headers });
assert.equal(analytics.status, 200);
const stats = await analytics.json();
results.processingMs = stats.processing;
results.processed = stats.processed;
results.cache = { hits: stats.hits, misses: stats.misses };
console.log(
  "Processing, cache, ranks",
  results.processingMs,
  results.cache,
  results.ranks,
);
assert.equal(stats.hits, 240);
assert.equal(stats.misses, 6);
assert.equal(stats.processed, 6);
await mkdir("docs/benchmarks", { recursive: true });
const save = () =>
  writeFile(
    "docs/benchmarks/local.json",
    JSON.stringify(results, null, 2) + "\n",
  );
await save();
const { data, ms } = await search(0, false, "ask");
const valid = data.sources.some(
  (s) =>
    s.version_id === versions[0] &&
    s.page === 1 &&
    s.content.includes(data.answer) &&
    data.answer.includes("60 days"),
);
results.generation = { ms, answer: data.answer, sourceMatches: valid };
console.log("Generated citation check", results.generation);
await save();
assert.ok(valid);
const removed = await fetch(urls[0].split("/versions/")[0], {
  headers,
  method: "DELETE",
});
assert.equal(removed.status, 204);
const denied = await fetch(root + "/search", {
  method: "POST",
  headers: { ...headers, "Content-Type": "application/json" },
  body: JSON.stringify({ question: cases[0][1], versions, topK: 5 }),
});
assert.equal(denied.status, 404);
console.log("Deleted source invalidated warm search");
