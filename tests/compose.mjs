import assert from "node:assert/strict";
import {origin,workspace,headers,upload,status} from "./local-stack.mjs";
const { readFile } = await import("node:fs/promises");
const scanned = await upload(
  "notice.pdf",
  await readFile("tests/fixtures/notice.pdf"),
);
const broken = await upload("broken.pdf", "%PDF-1.5\ninvalid\n%%EOF");
await status(scanned, "completed");
const [page] = await (await fetch(scanned + "/pages", { headers })).json();
assert.equal(page.extraction_method, "ocr");
assert.match(page.extracted_text, /60 days/);
await status(broken, "failed");
assert.equal(
  (await fetch(broken + "/retry", { method: "POST", headers })).status,
  202,
);
await status(broken, "failed");
console.log("OCR, failed job handling and manual retry passed");
const question = "What is the notice period?";
const version = scanned.split("/").at(-1);
async function rag(route, query, versions = [version]) {
  const response = await fetch(
    origin + "/api/v1/workspaces/" + workspace + "/" + route,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ question: query, versions }),
    },
  );
  assert.equal(response.status, 200);
  return response.json();
}
const contract = await upload(
  "contract.docx",
  await readFile("tests/fixtures/contract.docx"),
);
await status(contract, "completed");
const selected = [contract.split("/").at(-1), version];
const hits = await rag("search", question, selected);
assert.equal(hits[0].version_id, version);
const answer = await rag("ask", question, selected);
console.log("Local model result", answer.answer);
assert.match(answer.answer, /60 days/i);
assert.equal(answer.sources[0].page, 1);
assert.equal(answer.sources[0].id, hits[0].id);
const unsupported = await rag("ask", "What is the population of Madrid?");
assert.equal(unsupported.sources.length, 0);
console.log(
  "Hybrid retrieval, local generation, citation and abstention passed",
);
