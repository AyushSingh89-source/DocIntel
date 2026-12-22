import http from "k6/http";
import { check, sleep } from "k6";
import { Trend, Counter } from "k6/metrics";
import execution from "k6/execution";
const vus = Number(__ENV.USERS || 1);
if (![1, 4, 8].includes(vus)) throw Error("Use 1, 4 or 8 users");
export const options = {
  scenarios: {
    reads: {
      executor: "per-vu-iterations",
      vus,
      iterations: 600,
      maxDuration: "2m",
    },
  },
  summaryTrendStats: ["med", "p(95)", "p(99)", "max"],
  thresholds: { checks: ["rate==1"], measured: ["count==" + 600 * vus] },
};
const measured = new Counter("measured"),
  elapsed = new Trend("elapsed");
const names = ["list", "warm", "bypass"];
const latency = names.map((n) => new Trend(n, true));
const base = "http://api:4000/api/v1",
  mail = "http://mailpit:8025/api/v1/";
const Origin = "http://localhost:4109";
function expect(r, status) {
  if (r.status !== status) throw Error(r.url + " status " + r.status);
  return r;
}
export function setup() {
  const account = {
    name: "Benchmark",
    email: "load" + Date.now() + "@example.test",
    password: "Local-Test-" + Date.now() + "!x",
  };
  function auth(path, body, status) {
    return expect(
      http.post(base + "/auth/" + path, JSON.stringify(body), {
        headers: { Origin, "Content-Type": "application/json" },
      }),
      status,
    );
  }
  auth("register", account, 202);
  let message;
  for (let i = 0; i < 20 && !message; i++) {
    sleep(0.2);
    message = http
      .get(mail + "messages")
      .json()
      .messages.find((m) => m.To.some((t) => t.Address === account.email));
  }
  const token = http
    .get(mail + "message/" + message.ID)
    .json()
    .Text.match(/[0-9a-f]{64}/)[0];
  auth("verify-email", { token }, 204);
  const headers = {
    Origin,
    Authorization: "Bearer " + auth("login", account, 200).json().accessToken,
  };
  const root =
    base +
    "/workspaces/" +
    expect(http.get(base + "/workspaces", { headers }), 200).json()[0].id;
  const doc = expect(
    http.post(
      root + "/documents",
      {
        file: http.file(
          "The notice period is 60 days.",
          "notice.txt",
          "text/plain",
        ),
      },
      { headers },
    ),
    201,
  ).json();
  const version = doc.version.id;
  for (let i = 0; i < 40; i++) {
    sleep(0.5);
    if (
      http
        .get(root + "/documents/" + doc.id + "/versions", { headers })
        .json()[0].status === "completed"
    )
      break;
  }
  headers["Content-Type"] = "application/json";
  const body = JSON.stringify({
    question: "What is the notice period?",
    versions: [version],
  });
  expect(http.post(root + "/search", body, { headers }), 200);
  return { root, headers, body, version, id: doc.id };
}
export default function ({ root, headers, body, version, id }) {
  const n = __ITER % 3;
  const r =
    n === 0
      ? http.get(root + "/documents", { headers })
      : http.post(root + "/search", body, {
          headers:
            n === 1 ? headers : { ...headers, "Cache-Control": "no-cache" },
        });
  latency[n].add(r.timings.duration);
  measured.add(1);
  elapsed.add(Date.now() - execution.scenario.startTime);
  const key = Object.keys(r.headers).find(
    (k) => k.toLowerCase() === "x-docintel-cache",
  );
  check(r, {
    correct: (resp) =>
      resp.status === 200 &&
      (n === 0
        ? resp.json()[0].id === id
        : resp.json()[0].version_id === version &&
          resp.headers[key] === (n === 1 ? "HIT" : "BYPASS")),
  });
}
export function handleSummary(data) {
  const values = (n) => data.metrics[n]?.values;
  return {
    stdout:
      "DOCINTEL_RESULT " +
      JSON.stringify({
        vus,
        requests: values("measured")?.count,
        failed: values("checks")?.fails,
        elapsedMs: values("elapsed")?.max,
        list: values("list"),
        warm: values("warm"),
        bypass: values("bypass"),
      }) +
      "\n",
  };
}
