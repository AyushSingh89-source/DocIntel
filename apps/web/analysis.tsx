import { useState, useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Layers,
  Download,
  Sun,
  Moon,
  FileText,
  History,
  ScanText,
  GitCompare,
  AlignLeft,
  ArrowUp,
} from "lucide-react";
import "./analysis.css";

const modes = {
  executive: "Executive summary",
  detailed: "Detailed summary",
  takeaways: "Key takeaways",
  chapters: "Chapter summaries",
  actions: "Action items",
  entities: "Dates and entities",
  compare: "Compare documents",
  extract: "Extract fields",
};
type Mode = keyof typeof modes;
type Doc = { title: string; id: string; revision: number; version: string };
type Item = {
  id: string;
  title: string;
  status: string;
  version_number: number;
  version_id: string;
};
type Saved = { id: string; created_at: string; mode: Mode; documents: Doc[] };
type Report = Saved & {
  sampled: boolean;
  rows: {
    label: string;
    value: string;
    sources: { version: string; page: number; quote: string }[];
  }[];
};
function name(d: Doc) {
  return d.title + " · v" + d.revision;
}

export default function Analysis({
  access,
  dark,
  toggle,
}: {
  access: string;
  dark: boolean;
  toggle: () => void;
}) {
  const [params] = useSearchParams();
  const base =
    "/api/v1/workspaces/" + encodeURIComponent(params.get("workspace") || "");
  const [mode, setMode] = useState<Mode>("executive");
  const [docs, list] = useState<Item[]>([]);
  const [selected, choose] = useState<Doc[]>([]);
  const [versions, setVersions] = useState<Record<string, Item[]>>({});
  const [report, show] = useState<Report>();
  const [history, setHistory] = useState<Saved[]>([]);
  const [query, search] = useState("");
  const [offset, skip] = useState(0);
  const [older, move] = useState(0);
  const [busy, loading] = useState(false);
  const [error, fail] = useState("");
  const [filter, apply] = useState("");
  const [limit, more] = useState(50);
  const [refresh, reload] = useState(0);
  const [excerpt, read] = useState<{
    title: string;
    text: string;
    quote: string;
  }>();
  async function api(path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + access,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok)
      throw Error(
        res.status === 401
          ? "Session expired. Reload to reconnect."
          : res.status === 404
            ? "The report or a source is no longer available."
            : res.status === 429
              ? "Too many analyses. Try again in a minute."
              : (await res.json().catch(() => ({}))).error ||
                "Request failed. Check that local services are running.",
      );
    return res;
  }
  async function run(fn: () => Promise<void>) {
    fail("");
    loading(true);
    try {
      await fn();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      loading(false);
    }
  }
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        api(
          "/documents?offset=" +
            offset +
            "&search=" +
            encodeURIComponent(query),
        )
          .then((r) => r.json())
          .then((d) => {
            if (live) list(d);
          })
          .catch((e) => live && fail(e.message)),
      180,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, offset, refresh]);
  useEffect(() => {
    let live = true;
    api("/analysis?offset=" + older)
      .then((r) => r.json())
      .then((d) => {
        if (live) setHistory(d);
      })
      .catch((e) => live && fail(e.message));
    return () => {
      live = false;
    };
  }, [older, refresh]);
  function display(data?: Report) {
    show(data);
    apply("");
    more(50);
    read(undefined);
    if (data) {
      setMode(data.mode);
      choose(data.documents);
    }
  }
  function change(next: Doc[]) {
    choose(next);
    display();
  }
  function toggleDoc(doc: Doc) {
    change(
      selected.some((d) => d.version === doc.version)
        ? selected.filter((d) => d.version !== doc.version)
        : [...selected, doc],
    );
  }
  function checkbox(d: Doc, status: string) {
    const checked = selected.some((v) => v.version === d.version);
    return (
      <label className="an-check" key={d.version}>
        <input
          type="checkbox"
          aria-label={name(d)}
          disabled={
            status !== "completed" || (!checked && selected.length >= 5)
          }
          checked={checked}
          onChange={() => toggleDoc(d)}
        />
        <span>
          {name(d)} {status !== "completed" && "· " + status}
        </span>
      </label>
    );
  }
  async function download(format: string) {
    const response = await api("/analysis/" + report!.id + "?format=" + format);
    const a = document.createElement("a");
    a.download = "docintel-" + mode + "-" + report!.id + "." + format;
    a.href = URL.createObjectURL(await response.blob());
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  const rows = report?.rows.filter((r) => !filter || r.label === filter) || [];
  const compare = mode === "compare";
  return (
    <main className={"an " + (dark ? "an-dark" : "")}>
      <header>
        <Link to="/dashboard">
          <ArrowLeft />
          <Layers /> DocIntel
        </Link>
        <strong>Analysis</strong>
        <span className="ml-auto">Local processing</span>
        <button aria-label="Toggle theme" onClick={toggle}>
          {dark ? <Sun /> : <Moon />}
        </button>
      </header>
      <div className="an-layout">
        <aside>
          <h2>
            <FileText />
            Sources · {selected.length}/5
          </h2>
          <input
            type="search"
            aria-label="Find files"
            placeholder="Find files"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              skip(0);
            }}
          />
          <fieldset disabled={busy}>
            <div className="an-list">
              {docs.map((d) => (
                <div key={d.id}>
                  {checkbox(
                    {
                      id: d.id,
                      title: d.title,
                      version: d.version_id,
                      revision: d.version_number,
                    },
                    d.status,
                  )}
                  {d.version_number > 1 && (
                    <details
                      onToggle={(e) => {
                        if (e.currentTarget.open)
                          void run(async () => {
                            const items = await (
                              await api("/documents/" + d.id + "/versions")
                            ).json();
                            setVersions((prev) => ({ ...prev, [d.id]: items }));
                          });
                      }}
                    >
                      <summary>Earlier versions</summary>
                      {versions[d.id]
                        ?.filter((v) => v.id !== d.version_id)
                        .map((v) =>
                          checkbox(
                            {
                              id: d.id,
                              title: d.title,
                              version: v.id,
                              revision: v.version_number,
                            },
                            v.status,
                          ),
                        )}
                    </details>
                  )}
                </div>
              ))}
              {!docs.length && (
                <p>
                  No files found. <Link to="/dashboard">Open library</Link>
                </p>
              )}
            </div>
            <Pager value={offset} size={25} count={docs.length} move={skip} />
            <button onClick={() => reload(refresh + 1)}>Refresh files</button>
            <h2>
              <History />
              Saved analyses
            </h2>
            {!history.length && <p>No saved reports on this page.</p>}
            {history.map((h) => (
              <button
                key={h.id}
                className="an-saved"
                aria-current={h.id === report?.id}
                onClick={() =>
                  run(async () =>
                    display(await (await api("/analysis/" + h.id)).json()),
                  )
                }
              >
                {modes[h.mode]}
                <small>
                  {name(h.documents[0])} ·{" "}
                  {new Date(h.created_at).toLocaleString()}
                </small>
              </button>
            ))}
            <Pager value={older} size={20} count={history.length} move={move} />
          </fieldset>
        </aside>
        <section>
          <h1>Document analysis</h1>
          <fieldset disabled={busy} className="an-card">
            <div className="an-buttons">
              {(["executive", "compare", "extract"] as const).map((kind, i) => (
                <button
                  key={kind}
                  aria-pressed={
                    i === 0 ? !compare && mode !== "extract" : mode === kind
                  }
                  onClick={() => {
                    setMode(kind);
                    display();
                  }}
                >
                  {[<AlignLeft />, <GitCompare />, <ScanText />][i]}
                  {["Summarize", "Compare", "Extract"][i]}
                </button>
              ))}
            </div>
            {!compare && mode !== "extract" && (
              <select
                aria-label="Summary type"
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value as Mode);
                  display();
                }}
              >
                {Object.entries(modes)
                  .slice(0, 6)
                  .map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
              </select>
            )}
            <p>
              {compare
                ? "Choose two to five versions. Each is compared with source 1. Review potential conflicts and unmatched passages in context."
                : mode === "extract"
                  ? "Find labeled names, organizations, dates, amounts, invoice numbers, headings, table rows and keywords. Review detected fields before use."
                  : "Select completed sources. Each summary uses passages copied from the original text."}
            </p>
            {selected.map((d, i) => (
              <div key={d.version} className="an-selection">
                <b>{i + 1}</b>
                {name(d)}
                {compare && i > 0 && (
                  <button
                    aria-label={"Use " + name(d) + " as baseline"}
                    onClick={() =>
                      change([d, ...selected.filter((x) => x !== d)])
                    }
                  >
                    <ArrowUp />
                    Baseline
                  </button>
                )}
                <button
                  className="ml-auto"
                  aria-label={"Remove " + name(d)}
                  onClick={() => toggleDoc(d)}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              className="an-run"
              disabled={busy || selected.length < (compare ? 2 : 1)}
              onClick={() =>
                run(async () => {
                  display();
                  const data = await (
                    await api("/analysis", {
                      mode,
                      versions: selected.map((d) => d.version),
                    })
                  ).json();
                  display(data);
                  move(0);
                  reload(refresh + 1);
                })
              }
            >
              {busy ? "Working locally…" : "Run analysis"}
            </button>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          {report && (
            <article
              className="an-card"
              ref={(el) => {
                if (el && el.dataset.run !== report.id) {
                  el.dataset.run = report.id;
                  el.scrollIntoView({ block: "start" });
                }
              }}
            >
              <h2>
                {modes[report.mode]} · {report.rows.length} findings
              </h2>
              {report.sampled && (
                <p role="note">
                  Sampled up to 240 passages per source. Results may omit
                  details.
                </p>
              )}
              <div className="an-buttons">
                {["json", "csv"].map((f) => (
                  <button
                    key={f}
                    disabled={busy}
                    onClick={() => run(() => download(f))}
                  >
                    <Download />
                    {f.toUpperCase()}
                  </button>
                ))}
                <select
                  aria-label="Filter findings"
                  value={filter}
                  onChange={(e) => {
                    apply(e.target.value);
                    more(50);
                  }}
                >
                  <option value="">All findings</option>
                  {Array.from(new Set(report.rows.map((r) => r.label))).map(
                    (l) => (
                      <option key={l}>{l}</option>
                    ),
                  )}
                </select>
              </div>
              {!rows.length && (
                <p>No matching passages or fields were detected.</p>
              )}
              {rows.slice(0, limit).map((r, i) => (
                <div key={i} className="an-finding">
                  <small>{r.label}</small>
                  <div>{r.value}</div>
                  <div className={compare ? "an-pair" : ""}>
                    {r.sources.map((s) => {
                      const index = report.documents.findIndex(
                        (d) => d.version === s.version,
                      );
                      const d = report.documents[index];
                      return (
                        <div key={s.version}>
                          {compare && <blockquote>{s.quote}</blockquote>}
                          <button
                            className="an-ref"
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                const pages = await (
                                  await api(
                                    "/documents/" +
                                      d.id +
                                      "/versions/" +
                                      d.version +
                                      "/pages",
                                  )
                                ).json();
                                const text = pages.find(
                                  (p: { page_number: number }) =>
                                    p.page_number === s.page,
                                )?.extracted_text;
                                if (!text?.includes(s.quote))
                                  throw Error("Source passage unavailable.");
                                read({
                                  text,
                                  title: name(d) + " · Page " + s.page,
                                  quote: s.quote,
                                });
                              })
                            }
                          >
                            [{index + 1}] {name(d)} · Page {s.page}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {rows.length > limit && (
                <button onClick={() => more(limit + 50)}>Show more</button>
              )}
            </article>
          )}
        </section>
      </div>
      {excerpt && <Evidence {...excerpt} close={() => read(undefined)} />}
    </main>
  );
}
function Pager({
  value,
  count,
  size,
  move,
}: {
  value: number;
  count: number;
  size: number;
  move: (n: number) => void;
}) {
  return value || count === size ? (
    <div className="an-buttons">
      <button disabled={!value} onClick={() => move(value - size)}>
        Previous
      </button>
      <button disabled={count < size} onClick={() => move(value + size)}>
        Next
      </button>
    </div>
  ) : null;
}
function Evidence({
  title,
  text,
  quote,
  close,
}: {
  title: string;
  text: string;
  quote: string;
  close: () => void;
}) {
  const index = text.indexOf(quote);
  return (
    <dialog
      aria-label="Source evidence"
      ref={(el) => {
        if (el && !el.open) {
          el.showModal();
          el.querySelector("mark")?.scrollIntoView({ block: "center" });
        }
      }}
      onCancel={close}
    >
      <h2>
        {title}
        <button className="ml-auto" onClick={close}>
          Close
        </button>
      </h2>
      <div className="whitespace-pre-wrap">
        {text.slice(0, index)}
        <mark>{quote}</mark>
        {text.slice(index + quote.length)}
      </div>
    </dialog>
  );
}
