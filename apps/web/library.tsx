import { useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { UploadCloud, FileText, Plus } from "lucide-react";
type Props = { workspace: string; access: string };
type Doc = {
  version_id: string;
  id: string;
  title: string;
  version_number: number;
  size_bytes: number;
  status: string;
  tags: string[];
  collections: string[];
  folder_id: string | null;
};
type Item = { id: string; name: string };
const kinds = ["folder", "tag", "collection"] as const;
export function Library(props: Props) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <Files {...props} />
    </QueryClientProvider>
  );
}
function Files({ workspace, access }: Props) {
  const base = "/api/v1/workspaces/" + workspace + "/documents";
  const [params, set] = useState({
    search: "",
    sort: "new",
    folder: "",
    tag: "",
    collection: "",
    offset: "0",
  });
  const [note, report] = useState("");
  const [chosen, choose] = useState<string[]>([]);
  const [asking, ask] = useState(false);
  const [answer, respond] = useState("");
  const [sources, cite] = useState<
    {
      id: string;
      title: string;
      page: number;
      content: string;
      document_id: string;
      version_id: string;
    }[]
  >([]);
  const [busy, working] = useState(false);
  const [selected, select] = useState<Doc>();
  const [preview, show] = useState("");
  const auth = { Authorization: "Bearer " + access };
  async function api(path: string, method = "GET", data?: unknown) {
    const response = await fetch(base + path, {
      method,
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok)
      throw Error(
        response.status === 401
          ? "Session expired. Reload to reconnect."
          : "Request failed (" + response.status + ")",
      );
    return response;
  }
  const docs = useQuery<Doc[]>({
    queryKey: ["files", params],
    refetchInterval: (q) =>
      q.state.data?.some((v) => !["completed", "failed"].includes(v.status))
        ? 2500
        : false,
    queryFn: async () =>
      (
        await api(
          "?" +
            new URLSearchParams(Object.entries(params).filter(([, v]) => v)),
        )
      ).json(),
  });
  const lists = useQuery<Item[][]>({
    queryKey: ["labels"],
    queryFn: () =>
      Promise.all(kinds.map(async (k) => (await api("/" + k + "s")).json())),
  });
  const versions = useQuery<Doc[]>({
    queryKey: ["versions", selected?.id],
    refetchInterval: (q) =>
      q.state.data?.some((v) => !["completed", "failed"].includes(v.status))
        ? 2500
        : false,
    enabled: !!selected,
    queryFn: async () => (await api("/" + selected!.id + "/versions")).json(),
  });
  function filter(k: string, v: string) {
    set({ ...params, offset: "0", [k]: v });
  }
  async function run(fn: () => Promise<void>) {
    try {
      report("");
      await fn();
    } catch (e) {
      report((e as Error).message);
    }
  }
  async function upload(files: File[], id?: string) {
    if (busy || !files.length) return;
    if (files.length > 10) return report("Select up to ten files.");
    working(true);
    const results: string[] = [];
    for (const file of files) {
      const status = await new Promise<number>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", base + (id ? "/" + id + "/versions" : ""));
        xhr.setRequestHeader("Authorization", auth.Authorization);
        xhr.upload.onprogress = (e) =>
          report(
            file.name + " · " + Math.round((100 * e.loaded) / e.total) + "%",
          );
        xhr.onloadend = () => resolve(xhr.status);
        const form = new FormData();
        form.append("file", file);
        xhr.send(form);
      });
      results.push(
        file.name +
          " · " +
          ({
            201: "Uploaded",
            409: "Duplicate",
            413: "Too large",
            415: "Invalid format",
            401: "Reload to reconnect",
            429: "Upload limit reached. Try again in a minute.",
            503: "Storage unavailable. Retry shortly.",
          }[status] ?? "Failed"),
      );
    }
    working(false);
    report(results.join(" • "));
    select(undefined);
    show("");
    await docs.refetch();
  }
  async function open(version: Doc, download: boolean) {
    const blob = await (
      await api("/" + selected!.id + "/versions/" + version.id)
    ).blob();
    if (!download) {
      show((await blob.text()).slice(0, 50000));
      return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = selected!.title;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  return (
    <section className="library space-y-5 my-6">
      <h2 className="font-semibold text-xl">Document library</h2>
      <label
        tabIndex={busy ? -1 : 0}
        role="button"
        aria-disabled={busy}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.currentTarget.querySelector("input")?.click();
          }
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void upload(Array.from(e.dataTransfer.files));
        }}
        className="flex cursor-pointer flex-col items-center p-8 rounded-2xl bg-indigo-400/10 border border-dashed border-indigo-400"
      >
        <UploadCloud className="text-indigo-500 mb-2" />
        {busy ? "Uploading…" : "Drop files or choose from device"}
        <small>PDF, DOCX, TXT, JPG, PNG · Up to 10 files, 25 MiB each</small>
        <input
          hidden
          disabled={busy}
          type="file"
          multiple
          aria-label="Upload documents"
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </label>
      <p role="status" className="break-words">
        {note ||
          docs.error?.message ||
          lists.error?.message ||
          versions.error?.message}
      </p>
      <input
        placeholder="Search titles"
        aria-label="Search titles"
        value={params.search}
        onChange={(e) => filter("search", e.target.value)}
      />
      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Sort"
          value={params.sort}
          onChange={(e) => filter("sort", e.target.value)}
        >
          <option value="new">Newest first</option>
          <option value="name">Name</option>
        </select>
        {kinds.map((k, i) => (
          <div key={k} className="flex">
            <select
              aria-label={"Filter by " + k}
              value={params[k]}
              onChange={(e) => filter(k, e.target.value)}
            >
              <option value="">All {k}s</option>
              {lists.data?.[i].map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <button
              aria-label={"Create " + k}
              onClick={() =>
                run(async () => {
                  const name = prompt("New " + k + " name");
                  if (name) {
                    await api("/" + k + "s", "POST", { name });
                    await lists.refetch();
                  }
                })
              }
            >
              <Plus size={16} />
            </button>
          </div>
        ))}
      </div>
      {docs.isLoading ? (
        "Loading…"
      ) : docs.data?.length === 0 ? (
        <p className="empty">
          {params.search || params.folder || params.collection || params.tag
            ? "No matches. Try a different title or filter."
            : "Upload a document to start searching its contents."}
        </p>
      ) : (
        docs.data?.map((doc) => (
          <div key={doc.id} className="doc-row flex items-center gap-3">
            <input
              style={{ width: 18, margin: 0 }}
              aria-label={"Select " + doc.title}
              type="checkbox"
              checked={chosen.includes(doc.version_id)}
              disabled={doc.status !== "completed" || asking}
              onChange={(e) => {
                choose(
                  e.target.checked
                    ? [...chosen, doc.version_id]
                    : chosen.filter((x) => x !== doc.version_id),
                );
                respond("");
                cite([]);
              }}
            />
            <button
              className="flex items-center w-full gap-3 text-left"
              key={doc.id}
              onClick={() => {
                select(doc);
                show("");
              }}
            >
              <FileText className="text-indigo-500" />
              <span className="flex-1 truncate">{doc.title}</span>
              <small>
                v{doc.version_number} · {Math.ceil(doc.size_bytes / 1024)} KB ·{" "}
                <b data-state={doc.status}>{doc.status}</b>
              </small>
            </button>
          </div>
        ))
      )}
      {chosen.length > 0 && (
        <form
          className="space-y-3 bg-indigo-400/10 p-4 rounded-xl"
          onSubmit={async (e) => {
            e.preventDefault();
            const route =
              (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ||
              "ask";
            const question = new FormData(e.currentTarget).get("question");
            ask(true);
            respond("");
            cite([]);
            await run(async () => {
              const res = await fetch(
                "/api/v1/workspaces/" + workspace + "/" + route,
                {
                  method: "POST",
                  headers: { ...auth, "Content-Type": "application/json" },
                  body: JSON.stringify({ versions: chosen, question }),
                },
              );
              if (!res.ok)
                throw Error(
                  "Unable to query these versions. Reload to check access.",
                );
              const data = await res.json();
              respond(data.answer || "Ranked passages");
              cite(data.sources ?? data);
            });
            ask(false);
          }}
        >
          <strong>Local AI · {chosen.length} selected</strong>
          <input
            required
            minLength={2}
            maxLength={500}
            name="question"
            aria-label="Question"
            placeholder="Ask about your selection"
          />
          <div className="flex flex-wrap gap-2">
            <button disabled={asking} value="ask">
              Ask
            </button>
            <button disabled={asking} value="search">
              Semantic search
            </button>
            <button
              type="button"
              disabled={asking}
              onClick={() => {
                choose([]);
                respond("");
                cite([]);
              }}
            >
              Clear selection
            </button>
          </div>
          <p aria-live="polite">
            {asking ? "Reading selected documents…" : answer}
          </p>
          {sources.map((s, i) => (
            <details key={s.id}>
              <summary className="cursor-pointer">
                [{i + 1}] {s.title} · Page {s.page}
              </summary>
              <p className="whitespace-pre-wrap">{s.content}</p>
            </details>
          ))}
        </form>
      )}
      <div className="flex gap-2">
        <button
          disabled={!Number(params.offset)}
          onClick={() => filter("offset", String(+params.offset - 25))}
        >
          Previous
        </button>
        <button
          disabled={docs.data?.length !== 25}
          onClick={() => filter("offset", String(+params.offset + 25))}
        >
          Next
        </button>
      </div>
      {selected && (
        <article
          className="p-5 rounded-xl border border-indigo-400 space-y-4"
          key={selected.id}
        >
          <button className="float-right" onClick={() => select(undefined)}>
            Close
          </button>
          <h3 className="font-semibold">Document details</h3>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void run(async () => {
                await api("/" + selected.id, "PATCH", {
                  title: f.get("title"),
                  folder: f.get("folder") || null,
                  tags: f.getAll("tag"),
                  collections: f.getAll("collection"),
                });
                select(undefined);
                await docs.refetch();
              });
            }}
          >
            <label>
              Title
              <input name="title" defaultValue={selected.title} required />
            </label>
            {kinds.map((k, i) => (
              <label key={k} className="flex items-center gap-4 capitalize">
                {k}
                <select
                  name={k}
                  multiple={i !== 0}
                  defaultValue={
                    i === 0
                      ? (selected.folder_id ?? "")
                      : i === 1
                        ? selected.tags
                        : selected.collections
                  }
                >
                  {i === 0 && <option value="">Unfiled</option>}
                  {lists.data?.[i].map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button>Save changes</button>
          </form>
          <label>
            Upload new version
            <input
              type="file"
              disabled={busy}
              onChange={(e) =>
                void upload(Array.from(e.target.files ?? []), selected.id)
              }
            />
          </label>
          {versions.data?.map((v) => (
            <div className="flex flex-wrap gap-2" key={v.id}>
              Version {v.version_number}
              <small>{v.status}</small>
              {v.status === "completed" && (
                <button
                  onClick={() =>
                    run(async () => {
                      const pages = await (
                        await api(
                          "/" + selected.id + "/versions/" + v.id + "/pages",
                        )
                      ).json();
                      show(
                        pages
                          .map(
                            (p: {
                              page_number: number;
                              extracted_text: string;
                              extraction_method: string;
                            }) =>
                              "Page " +
                              p.page_number +
                              " · " +
                              p.extraction_method +
                              "\n" +
                              p.extracted_text,
                          )
                          .join("\n\n"),
                      );
                    })
                  }
                >
                  Extracted text
                </button>
              )}
              {v.status === "failed" && (
                <button
                  onClick={() =>
                    run(async () => {
                      await api(
                        "/" + selected.id + "/versions/" + v.id + "/retry",
                        "POST",
                      );
                      await Promise.all([docs.refetch(), versions.refetch()]);
                    })
                  }
                >
                  Retry
                </button>
              )}
              <button onClick={() => run(() => open(v, true))}>Download</button>
              {(v as Doc & { mime_type: string }).mime_type ===
                "text/plain" && (
                <button onClick={() => run(() => open(v, false))}>
                  Preview text
                </button>
              )}
            </div>
          ))}
          {preview && (
            <pre className="whitespace-pre-wrap break-words max-h-80 overflow-auto">
              {preview}
            </pre>
          )}
          <button
            className="text-red-500"
            onClick={() =>
              run(async () => {
                if (
                  confirm(
                    "Delete all versions, linked conversations and saved analyses permanently?",
                  )
                ) {
                  await api("/" + selected.id, "DELETE");
                  select(undefined);
                  await docs.refetch();
                }
              })
            }
          >
            Delete document
          </button>
        </article>
      )}
    </section>
  );
}
