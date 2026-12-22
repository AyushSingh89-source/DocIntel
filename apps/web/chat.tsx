import { useState, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import {
  Layers,
  ArrowLeft,
  Plus,
  Search,
  FileText,
  MessageSquare,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Moon,
  Sun,
  Sparkles,
  BookOpen,
} from "lucide-react";
import "./chat.css";
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

type FileRef = {
  id: string;
  version_id: string;
  version_number: number;
  mime_type: string;
  title: string;
  status?: string;
};
type Citation = { version: string; page: number; quote: string };
type Summary = { id: string; title: string };
type Thread = Summary & {
  documents: FileRef[];
  messages: {
    id: string;
    role: string;
    content: string;
    sources: Citation[];
  }[];
};
type Focus = { doc: FileRef; page: number; quote?: string };
type Props = { access: string; dark: boolean; toggle: () => void };

function Preview({
  focus,
  base,
  access,
}: {
  focus: Focus;
  base: string;
  access: string;
}) {
  const { doc, quote } = focus;
  const [page, setPage] = useState(focus.page);
  useEffect(() => setPage(focus.page), [focus]);
  const [count, total] = useState(0);
  const [url, setUrl] = useState("");
  const [pdfFile, setPdfFile] = useState<File>();
  const [pages, text] = useState<
    { page_number: number; extracted_text: string }[]
  >([]);
  const [error, fail] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(300);
  const pdf = doc.mime_type === "application/pdf";
  const image = doc.mime_type.startsWith("image/");
  useEffect(() => {
    const view = host.current!;
    const observer = new ResizeObserver(() => {
      if (view.clientWidth) resize(view.clientWidth);
    });
    observer.observe(view);
    const abort = new AbortController();
    const path = base + "/documents/" + doc.id + "/versions/" + doc.version_id;
    async function load() {
      const res = await fetch(path + (pdf || image ? "" : "/pages"), {
        headers: { Authorization: "Bearer " + access },
        signal: abort.signal,
      });
      if (!res.ok) throw Error();
      if (pdf || image) {
        const blob = await res.blob();
        if (!abort.signal.aborted) {
          if (pdf)
            setPdfFile(
              new File([blob], doc.title, { type: "application/pdf" }),
            );
          else {
            const reader = new FileReader();
            reader.onload = () => {
              if (!abort.signal.aborted) setUrl(String(reader.result));
            };
            reader.readAsDataURL(blob);
          }
        }
      } else {
        text(await res.json());
      }
    }
    load().catch(() => {
      if (!abort.signal.aborted)
        fail("Preview unavailable. Check your session and document access.");
    });
    return () => {
      abort.abort();
      observer.disconnect();
    };
  }, [doc.version_id]);
  const active = page === focus.page ? quote : undefined;
  const content =
    pages.find((p) => p.page_number === page)?.extracted_text ?? "";
  const index = active ? content.indexOf(active) : -1;
  function highlight() {
    const spans = host.current?.querySelectorAll(".textLayer span");
    if (!spans || !active) return;
    const all = Array.from(spans)
      .map((s) => s.textContent)
      .join("")
      .replace(/\s/g, "");
    const needle = active.replace(/\s/g, "");
    const start = all.indexOf(needle);
    if (start < 0) return;
    let offset = 0;
    spans.forEach((s) => {
      const end = offset + (s.textContent || "").replace(/\s/g, "").length;
      if (offset < start + needle.length && end > start) s.classList.add("hit");
      offset = end;
    });
    host.current?.querySelector(".hit")?.scrollIntoView({ block: "nearest" });
  }
  return (
    <>
      <div className="di-row">
        <FileText />
        <strong className="truncate">{doc.title}</strong>
        <small>v{doc.version_number}</small>
      </div>
      {pdf && (
        <div className="di-row justify-center">
          <button
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </button>
          Page {page} of {count || "…"}
          <button
            aria-label="Next page"
            disabled={page >= count}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
      {active && (
        <blockquote>
          <small>Source passage · Page {page}</small>
          <br />
          <mark>{active}</mark>
        </blockquote>
      )}
      <div ref={host} className="di-paper">
        {error ||
          (!url && !pdfFile && !pages.length ? (
            "Loading preview…"
          ) : pdf ? (
            <Document
              file={pdfFile}
              onLoadSuccess={(p) => total(p.numPages)}
              onLoadError={() => fail("Unable to render PDF.")}
            >
              <Page
                key={page}
                pageNumber={page}
                width={width}
                renderAnnotationLayer={false}
                onRenderTextLayerSuccess={highlight}
              />
            </Document>
          ) : image ? (
            <img src={url} alt={doc.title} />
          ) : (
            <p className="whitespace-pre-wrap">
              {index < 0 ? (
                content
              ) : (
                <>
                  {content.slice(0, index)}
                  <mark>{active}</mark>
                  {content.slice(index + active!.length)}
                </>
              )}
            </p>
          ))}
      </div>
    </>
  );
}

export default function Chat(props: Props) {
  const [params, setParams] = useSearchParams();
  const workspace = params.get("workspace") || "";
  const id = params.get("id") || "";
  return (
    <Workspace
      key={workspace + id}
      {...props}
      base={"/api/v1/workspaces/" + encodeURIComponent(workspace)}
      id={id}
      open={(value) =>
        setParams(value ? { workspace, id: value } : { workspace })
      }
    />
  );
}
function Workspace({
  base,
  id,
  open,
  access,
  dark,
  toggle,
}: Props & { base: string; id: string; open: (id: string) => void }) {
  const [docs, files] = useState<FileRef[]>([]);
  const [selected, pick] = useState<FileRef[]>([]);
  const [history, list] = useState<Summary[]>([]);
  const [thread, setThread] = useState<Thread>();
  const [focus, view] = useState<Focus>();
  const [filter, search] = useState("");
  const [offset, skip] = useState(0);
  const [older, move] = useState(0);
  const [panel, tab] = useState(id ? "Chat" : "Files");
  const [draft, write] = useState("");
  const [pending, progress] = useState("");
  const [error, fail] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const headers = { Authorization: "Bearer " + access };
  async function get(path: string) {
    const response = await fetch(base + path, { headers });
    if (!response.ok)
      throw Error(
        response.status === 401
          ? "Session expired. Reload this page."
          : "This conversation or workspace is unavailable.",
      );
    return response.json();
  }
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        get(
          "/documents?offset=" +
            offset +
            "&search=" +
            encodeURIComponent(filter),
        )
          .then((data) => {
            if (live) files(data);
          })
          .catch((e) => live && fail(e.message)),
      180,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [filter, offset]);
  useEffect(() => {
    get("/conversations?offset=" + older)
      .then(list)
      .catch((e) => fail(e.message));
  }, [older]);
  useEffect(() => {
    if (id)
      get("/conversations/" + id)
        .then((data: Thread) => {
          setThread(data);
          pick(data.documents);
          const citation = data.messages.at(-1)?.sources[0];
          view({
            doc:
              data.documents.find((d) => d.version_id === citation?.version) ??
              data.documents[0],
            page: citation?.page ?? 1,
            quote: citation?.quote,
          });
        })
        .catch((e) => fail(e.message));
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [thread, pending, panel]);
  function preview(doc: FileRef, c?: Citation) {
    view({ doc, page: c?.page ?? 1, quote: c?.quote });
    tab("Source");
  }
  function reset() {
    if (id) open("");
    else {
      pick([]);
      view(undefined);
      write("");
      fail("");
      tab("Files");
    }
  }
  async function send() {
    if (!selected.length || pending || draft.trim().length < 2) return;
    fail("");
    progress("Finding evidence…");
    try {
      const res = await fetch(base + "/conversations", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          question: draft,
          versions: selected.map((d) => d.version_id),
          conversation: id || undefined,
        }),
      });
      if (!res.ok || !res.body)
        throw Error(
          res.status === 401
            ? "Session expired. Reload this page."
            : "Check access to all selected documents.",
        );
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "",
        partial = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += chunk.value;
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          const event = JSON.parse(line);
          if (event.error) throw Error(event.error);
          if (event.status) progress(event.status);
          if (event.delta) {
            partial += event.delta;
            progress(partial);
          }
          if (event.thread) {
            const data: Thread = event.thread;
            if (!id) {
              open(data.id);
              return;
            }
            setThread(data);
            write("");
            progress("");
            const c = data.messages.at(-1)?.sources[0];
            if (c)
              view({
                doc: selected.find((d) => d.version_id === c.version)!,
                page: c.page,
                quote: c.quote,
              });
            return;
          }
        }
      }
      throw Error("Connection ended. Reopen history before retrying.");
    } catch (e) {
      fail((e as Error).message);
      progress("");
    }
  }
  return (
    <main className={"di " + (dark ? "night" : "")} data-panel={panel}>
      <header className="di-row">
        <Link to="/dashboard" className="di-row">
          <ArrowLeft />
          <Layers /> DocIntel
        </Link>
        <span>AI workspace</span>
        <small className="ml-auto">● Local AI</small>
        <button aria-label="Toggle theme" onClick={toggle}>
          {dark ? <Sun /> : <Moon />}
        </button>
      </header>
      <nav>
        {["Files", "Chat", "Source"].map((p) => (
          <button key={p} aria-pressed={panel === p} onClick={() => tab(p)}>
            {p}
          </button>
        ))}
      </nav>
      <div className="di-grid">
        <aside className="di-files">
          <button
            className="di-primary di-row"
            disabled={!!pending}
            onClick={reset}
          >
            <Plus />
            New chat
          </button>
          <h2>Documents · {selected.length} selected</h2>
          {id ? (
            <small>Versions pinned to this chat</small>
          ) : (
            <label className="di-row">
              <Search />
              <input
                value={filter}
                aria-label="Find documents"
                placeholder="Find documents"
                onChange={(e) => {
                  search(e.target.value);
                  skip(0);
                }}
              />
            </label>
          )}
          {(id ? selected : docs).map((doc) => (
            <div className="di-row di-file" key={doc.version_id}>
              {!id && (
                <input
                  type="checkbox"
                  aria-label={"Include " + doc.title}
                  checked={selected.some(
                    (d) => d.version_id === doc.version_id,
                  )}
                  disabled={
                    !!pending ||
                    doc.status !== "completed" ||
                    (selected.length >= 20 && !selected.includes(doc))
                  }
                  onChange={(e) => {
                    if (e.target.checked) {
                      pick([...selected, doc]);
                      view({ doc, page: 1 });
                    } else
                      pick(
                        selected.filter((d) => d.version_id !== doc.version_id),
                      );
                  }}
                />
              )}
              <button className="di-row min-w-0" onClick={() => preview(doc)}>
                <FileText />
                <span className="truncate">{doc.title}</span>
                <small>
                  {!id && doc.status !== "completed"
                    ? doc.status
                    : "v" + doc.version_number}
                </small>
              </button>
            </div>
          ))}
          {!id &&
            (!docs.length ? (
              <p>
                No matches. <Link to="/dashboard">Open library</Link>
              </p>
            ) : null)}
          {!id && <Pager offset={offset} count={docs.length} change={skip} />}
          {selected.length > 0 && (
            <button className="di-mobile" onClick={() => tab("Chat")}>
              Go to chat →
            </button>
          )}
          <h2>Conversations</h2>
          {!history.length && <small>No conversations on this page</small>}
          {history.map((h) => (
            <button
              key={h.id}
              className="di-row di-history"
              disabled={!!pending}
              aria-current={id === h.id}
              onClick={() => {
                open(h.id);
                tab("Chat");
              }}
            >
              <MessageSquare />
              <span className="truncate">{h.title}</span>
            </button>
          ))}
          <Pager offset={older} count={history.length} change={move} />
        </aside>
        <section className="di-chat">
          <div className="di-row di-title">
            <Sparkles />
            <strong className="truncate">
              {thread?.title || "New conversation"}
            </strong>
          </div>
          <div className="di-feed">
            {!thread && !pending && (
              <div className="di-empty">
                <Sparkles />
                <h1>Ask your documents</h1>
                <p>
                  {selected.length
                    ? "Ask a question about your selected sources."
                    : "Select completed documents in Files to begin."}
                </p>
              </div>
            )}
            {thread?.messages.map((m) => (
              <article key={m.id} className={m.role}>
                <small>{m.role === "user" ? "You" : "DocIntel"}</small>
                <p>{m.content}</p>
                {m.sources.map((c) => {
                  const doc = selected.find((d) => d.version_id === c.version)!;
                  return (
                    <button
                      className="di-row di-cite"
                      key={c.version + c.page}
                      onClick={() => preview(doc, c)}
                    >
                      <BookOpen />
                      {doc.title} · Page {c.page}
                    </button>
                  );
                })}
              </article>
            ))}
            {pending && (
              <>
                <article className="user">{draft}</article>
                <p role="status">{pending}</p>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div ref={end} />
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="di-row"
          >
            <textarea
              rows={2}
              maxLength={500}
              aria-label="Message"
              disabled={!!pending || !selected.length}
              placeholder="Ask a question…"
              value={draft}
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              className="di-primary"
              aria-label="Send question"
              disabled={
                !selected.length || !!pending || draft.trim().length < 2
              }
            >
              <ArrowUp />
            </button>
          </form>
        </section>
        <aside className="di-source">
          <h2>Source preview</h2>
          {focus ? (
            <Preview
              key={focus.doc.version_id + focus.page + focus.quote}
              focus={focus}
              base={base}
              access={access}
            />
          ) : (
            <div className="di-empty">
              <BookOpen />
              Choose a file or citation to preview it here.
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
function Pager({
  offset,
  count,
  change,
}: {
  offset: number;
  count: number;
  change: (n: number) => void;
}) {
  return offset || count === 25 ? (
    <div className="di-row">
      <button disabled={!offset} onClick={() => change(offset - 25)}>
        Previous
      </button>
      <button disabled={count < 25} onClick={() => change(offset + 25)}>
        Next
      </button>
    </div>
  ) : null;
}
