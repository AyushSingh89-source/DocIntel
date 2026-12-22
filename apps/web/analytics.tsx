import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import {
  ArrowLeft,
  Layers,
  RefreshCw,
  Moon,
  Sun,
  FileText,
  Activity,
  Database,
  Timer,
} from "lucide-react";
import "./analytics.css";

type Metric = {
  operation: string;
  requests: number;
  percentiles: number[] | null;
};
type Day = { day: string; requests: number; retrievals: number; hits: number };
type Stats = {
  name: string;
  measured_at: string;
  since: string;
  documents: number;
  bytes: number;
  statuses: Record<string, number> | null;
  metrics: Metric[];
  activity: Day[] | null;
  hits: number;
  misses: number;
  processed: number;
  processing: number[] | null;
  reports: number;
  answers: number;
};
const colors: Record<string, string> = {
  completed: "#13a68c",
  processing: "#6366f1",
  queued: "#92a4c8",
  retrying: "#d78c23",
  failed: "#e46678",
};
const duration = (n?: number) =>
  n === undefined
    ? "—"
    : n >= 1000
      ? (n / 1000).toFixed(2) + " s"
      : n.toFixed(1) + " ms";
const labels: Record<string, string> = {
  API: "All measured requests",
  retrieval: "Retrieval only",
  "POST search": "Search",
  "POST ask": "Ask",
  "POST conversations": "Chat turns",
  "GET conversations": "Chat history",
  "POST analysis": "Analysis",
  "GET analysis": "Report reads",
  "GET documents": "Library reads",
  "POST documents": "Library writes",
  "PATCH documents": "Edit metadata",
  "DELETE documents": "Delete documents",
};
export default function Analytics({
  access,
  dark,
  toggle,
}: {
  access: string;
  dark: boolean;
  toggle: () => void;
}) {
  const [params] = useSearchParams();
  const workspace = params.get("workspace") || "";
  const [days, setDays] = useState(7);
  const [refresh, reload] = useState(0);
  const [stats, set] = useState<Stats>();
  const [error, fail] = useState("");
  const [series, select] = useState<"requests" | "retrievals" | "hits">(
    "requests",
  );
  useEffect(() => {
    const controller = new AbortController();
    set(undefined);
    fail("");
    fetch(
      "/api/v1/workspaces/" +
        encodeURIComponent(workspace) +
        "/analytics?days=" +
        days,
      {
        signal: controller.signal,
        headers: { Authorization: "Bearer " + access },
      },
    )
      .then(async (res) => {
        if (!res.ok)
          throw Error(
            res.status === 401
              ? "Session expired. Reload to reconnect."
              : "Analytics unavailable. Check workspace access.",
          );
        return res.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) set(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [days, refresh, access, workspace]);
  const api = stats?.metrics.find((m) => m.operation === "API");
  const lookups = stats ? stats.hits + stats.misses : 0;
  const rate = stats && lookups ? (100 * stats.hits) / lookups : null;
  const status = Object.entries(stats?.statuses ?? {}).map(([name, value]) => ({
    name,
    value,
  }));
  const activity = stats
    ? Array.from({ length: days }, (_, i) => {
        const day = new Date(Date.parse(stats.since) + i * 86400000)
          .toISOString()
          .slice(0, 10);
        return (
          stats.activity?.find((row) => row.day === day) ?? {
            day,
            requests: 0,
            retrievals: 0,
            hits: 0,
          }
        );
      })
    : [];
  const color =
    series === "requests"
      ? "#7465ec"
      : series === "hits"
        ? "#13a68c"
        : "#418dd7";
  return (
    <main className={"metrics " + (dark ? "metrics-night" : "")}>
      <header>
        <Link to="/dashboard">
          <ArrowLeft />
          <Layers /> DocIntel
        </Link>
        <span>Analytics</span>
        <button className="ml-auto" onClick={toggle} aria-label="Toggle theme">
          {dark ? <Sun /> : <Moon />}
        </button>
      </header>
      <div className="metrics-wrap">
        <div className="metrics-top">
          <div>
            <h1>Workspace analytics</h1>
            <p>{stats?.name} · Your activity · UTC</p>
          </div>
          <div className="metrics-tools">
            <select
              aria-label="Date range"
              value={days}
              onChange={(e) => setDays(+e.target.value)}
            >
              {[1, 7, 30, 90].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "Today" : "Last " + n + " days"}
                </option>
              ))}
            </select>
            <button
              aria-label="Refresh metrics"
              onClick={() => reload((x) => x + 1)}
            >
              <RefreshCw />
            </button>
          </div>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : !stats ? (
          <p role="status">Loading measurements…</p>
        ) : (
          <>
            <div className="metrics-cards">
              <article>
                <h2>
                  <FileText />
                  Documents now
                </h2>
                <strong>{stats.documents}</strong>
                <p>{stats.bytes.toLocaleString()} bytes across all versions</p>
              </article>
              <article>
                <h2>
                  <Activity />
                  API requests
                </h2>
                <strong>{api?.requests ?? 0}</strong>
                <p>
                  {stats.answers} chat replies · {stats.reports} saved reports
                </p>
              </article>
              <article>
                <h2>
                  <Timer />
                  Median API latency
                </h2>
                <strong>{duration(api?.percentiles?.[0])}</strong>
                <p>P95 {duration(api?.percentiles?.[1])}</p>
              </article>
              <article>
                <h2>
                  <Database />
                  Cache hit rate
                </h2>
                <strong>{rate === null ? "—" : rate.toFixed(1) + "%"}</strong>
                <p>
                  {stats.hits} hits · {stats.misses} misses
                </p>
              </article>
            </div>
            <div className="metrics-grid">
              <article>
                <div className="metrics-top">
                  <h2>Daily activity</h2>
                  <select
                    aria-label="Activity metric"
                    value={series}
                    onChange={(e) => select(e.target.value as typeof series)}
                  >
                    <option value="requests">API requests</option>
                    <option value="retrievals">Retrievals</option>
                    <option value="hits">Cache hits</option>
                  </select>
                </div>
                {activity.some((d) => d[series]) ? (
                  <div className="metrics-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={activity}
                        margin={{ right: 18, left: -8, top: 12 }}
                      >
                        <defs>
                          <linearGradient
                            id="fillActivity"
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0%"
                              stopColor={color}
                              stopOpacity={0.35}
                            />
                            <stop
                              offset="100%"
                              stopColor={color}
                              stopOpacity={0.02}
                            />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="var(--line)" vertical={false} />
                        <XAxis
                          tickFormatter={(v) => v.slice(5)}
                          dataKey="day"
                          minTickGap={24}
                          tickLine={false}
                          axisLine={false}
                          stroke="var(--muted)"
                        />
                        <YAxis
                          allowDecimals={false}
                          width={54}
                          tickLine={false}
                          axisLine={false}
                          stroke="var(--muted)"
                        />
                        <Tooltip
                          contentStyle={{
                            background: "var(--surface)",
                            borderColor: "var(--line)",
                            borderRadius: 10,
                          }}
                        />
                        <Area
                          dataKey={series}
                          stroke={color}
                          fill="url(#fillActivity)"
                          strokeWidth={2.5}
                          dot={days <= 7}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="metrics-empty">
                    No matching activity in this period.
                  </p>
                )}
              </article>
              <article>
                <h2>Current document status</h2>
                {status.length ? (
                  <>
                    <div className="metrics-ring">
                      <PieChart width={172} height={172}>
                        <Pie
                          data={status}
                          dataKey="value"
                          innerRadius={58}
                          outerRadius={77}
                          isAnimationActive={false}
                          stroke="none"
                        >
                          {status.map((s) => (
                            <Cell key={s.name} fill={colors[s.name]} />
                          ))}
                        </Pie>
                      </PieChart>
                      <strong>{stats.documents}</strong>
                    </div>
                    {status.map((s) => (
                      <div className="metrics-key" key={s.name}>
                        <i style={{ background: colors[s.name] }} />
                        {s.name}
                        <b className="ml-auto">{s.value}</b>
                      </div>
                    ))}
                  </>
                ) : (
                  <p className="metrics-empty">
                    Upload a document to see its status.
                  </p>
                )}
              </article>
            </div>
            <article>
              <h2>Latency by operation</h2>
              <p>
                Successful requests in the selected period. Retrieval is a stage
                within search, questions and chat. Processing measures the final
                successful worker attempt.
              </p>
              <div className="metrics-scroll">
                <table>
                  <thead>
                    <tr>
                      {["Operation", "Samples", "P50", "P95", "P99"].map(
                        (t) => (
                          <th key={t}>{t}</th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ...stats.metrics,
                      {
                        operation: "Document processing",
                        requests: stats.processed,
                        percentiles: stats.processing,
                      },
                    ].map((m) => (
                      <tr key={m.operation}>
                        <td>{labels[m.operation] ?? m.operation}</td>
                        <td>{m.requests}</td>
                        {[0, 1, 2].map((i) => (
                          <td key={i}>{duration(m.percentiles?.[i])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
            <footer>
              Updated {new Date(stats.measured_at).toUTCString()} · Cache rate
              excludes bypasses and outages. A dash means no observations.
            </footer>
          </>
        )}
      </div>
    </main>
  );
}
