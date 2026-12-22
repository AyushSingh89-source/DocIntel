import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
const isolated = process.env.DOCINTEL_PHASE9 === "1";
const origin = isolated ? "http://localhost:4109" : "http://localhost:4000";
const mail = isolated ? "http://localhost:8109" : "http://localhost:8025";
const inbox = mail + "/api/v1/messages";
const account = {
  name: "Integration",
  email: randomUUID() + "@example.test",
  password: randomUUID(),
};
async function post(route, body, status) {
  const response = await fetch(origin + "/api/v1/auth/" + route, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, route);
  return response;
}
await post("register", account, 202);
let token;
for (let i = 0; i < 20 && !token; i++) {
  const box = await (await fetch(inbox)).json();
  const message = box.messages.find((m) =>
    m.To.some((t) => t.Address === account.email),
  );
  if (message)
    token = (
      await (await fetch(mail + "/api/v1/message/" + message.ID)).json()
    ).Text.match(/[0-9a-f]{64}/)?.[0];
  else await wait(500);
}
assert.ok(token, "verification mail missing");
await post("verify-email", { token }, 204);
const { accessToken } = await (await post("login", account, 200)).json();
const spaces = await fetch(origin + "/api/v1/workspaces", {
  headers: { Authorization: "Bearer " + accessToken },
});
assert.equal(spaces.status, 200);
const memberships = await spaces.json();
assert.equal(memberships.length, 1);
console.log("Compose registration, email, login and workspace passed");
const workspace = memberships[0].id;
const base = origin + "/api/v1/workspaces/" + workspace + "/documents";
const headers = { Origin: origin, Authorization: "Bearer " + accessToken };
async function upload(name, bytes) {
  const form = new FormData();
  form.append("file", new Blob([bytes]), name);
  const response = await fetch(base, { method: "POST", headers, body: form });
  assert.equal(response.status, 201);
  const { id, version } = await response.json();
  return base + "/" + id + "/versions/" + version.id;
}
async function status(url, expected) {
  for (let attempt = 0; attempt < 90; attempt++) {
    const versions = await (
      await fetch(url.slice(0, url.lastIndexOf("/")), { headers })
    ).json();
    if (versions[0].status === expected) return;
    await wait(1000);
  }
  assert.fail("Timed out waiting for " + expected);
}
export { origin, workspace, headers, upload, status };
