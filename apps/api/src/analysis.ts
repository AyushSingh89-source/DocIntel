import { Router } from "express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import type { Query, Transaction } from "./app.js";
import { authorized } from "./retrieval.js";

const request = z
  .object({
    mode: z.enum([
      "executive",
      "detailed",
      "takeaways",
      "chapters",
      "actions",
      "entities",
      "compare",
      "extract",
    ]),
    versions: z.array(z.uuid()).min(1).max(5),
  })
  .refine(
    (b) =>
      new Set(b.versions).size === b.versions.length &&
      (b.mode !== "compare" || b.versions.length >= 2),
  );
const output = z.object({
  sampled: z.boolean(),
  rows: z
    .array(
      z.object({
        label: z.string().max(100),
        value: z.string().max(720),
        sources: z
          .array(
            z.object({
              index: z.number().int().nonnegative(),
              quote: z.string().min(1).max(720),
            }),
          )
          .min(1)
          .max(2),
      }),
    )
    .max(2000),
});
type DocumentRef = {
  id: string;
  version: string;
  title: string;
  revision: number;
};
type Page = { version: string; page: number; text: string };
type Report = {
  mode: string;
  documents: DocumentRef[];
  sampled: boolean;
  rows: {
    label: string;
    value: string;
    sources: { version: string; page: number; quote: string }[];
  }[];
};
function cell(value: string | number | boolean) {
  let text = String(value);
  if (/^[\s\uFEFF]*[=+@\-＝＋－＠]|^[\r\n\t]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function csv(report: Report) {
  const lines = [
    "mode,sampled,finding,field,value,source,document,version,version_id,page,evidence",
  ];
  report.rows.forEach((row, i) =>
    row.sources.forEach((s) => {
      const number = report.documents.findIndex((d) => d.version === s.version);
      const doc = report.documents[number];
      lines.push(
        [
          report.mode,
          report.sampled,
          i + 1,
          row.label,
          row.value,
          number + 1,
          doc.title,
          doc.revision,
          doc.version,
          s.page,
          s.quote,
        ]
          .map(cell)
          .join(","),
      );
    }),
  );
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export function analysis(q: Query, tx: Transaction) {
  const api = Router({ mergeParams: true });
  api.use((req, res, next) => {
    res.locals.w = z.uuid().parse((req.params as Record<string, string>).wid);
    next();
  });
  api.post("/", rateLimit({ limit: 12, windowMs: 60000 }), async (req, res) => {
    const { w, uid } = res.locals;
    const { versions, mode } = request.parse(req.body);
    if (!(await authorized(q, w, uid, versions))) return res.sendStatus(404);
    const docs = (await q(
      `select d.id,d.title,v.version_number revision,v.id version from document_versions v
 join documents d on d.id=v.document_id where v.id=any($1::uuid[]) and d.workspace_id=$2 and d.owner_id=$3 and d.deleted_at is null
 order by array_position($1::uuid[],v.id)`,
      versions,
      w,
      uid,
    )) as DocumentRef[];
    const pages = (await q(
      `select p.version_id version,p.page_number page,p.extracted_text as text from document_pages p
 join document_versions v on v.id=p.version_id join documents d on d.id=v.document_id
 where p.version_id=any($1::uuid[]) and p.workspace_id=$2 and d.owner_id=$3 and d.deleted_at is null
 order by array_position($1::uuid[],p.version_id),p.page_number`,
      versions,
      w,
      uid,
    )) as Page[];
    if (
      docs.length !== versions.length ||
      new Set(pages.map((p) => p.version)).size !== versions.length
    )
      return res.sendStatus(409);
    if (pages.reduce((n, p) => n + p.text.length, 0) > 2000000)
      return res
        .status(413)
        .json({
          error:
            "Select fewer documents. The combined limit is two million characters.",
        });
    const response = await fetch("http://models:8001/analysis", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode, pages }),
      signal: AbortSignal.timeout(300000),
    });
    if (response.status === 422)
      return res
        .status(422)
        .json({
          error: "Too many results or no usable text. Try a smaller selection.",
        });
    if (!response.ok) return res.sendStatus(503);
    const data = output.parse(await response.json());
    const report: Report = {
      mode,
      documents: docs,
      sampled: data.sampled,
      rows: data.rows.map((row) => ({
        ...row,
        sources: row.sources.map((s) => {
          const p = pages[s.index];
          if (!p || !p.text.includes(s.quote))
            throw Error("Invalid analysis evidence");
          return { version: p.version, page: p.page, quote: s.quote };
        }),
      })),
    };
    const saved = await tx(async (db) => {
      await db(
        "select d.id from documents d join document_versions v on v.document_id=d.id where v.id=any($1::uuid[]) order by d.id for share of d",
        versions,
      );
      if (!(await authorized(db, w, uid, versions))) return;
      const [run] = await db(
        "insert into analysis_runs(workspace_id,user_id,type,status,result_json) values($1,$2,$3,'completed',$4) returning id,created_at",
        w,
        uid,
        mode,
        JSON.stringify(report),
      );
      for (const version of versions) {
        const refs = report.rows.flatMap((row, i) =>
          row.sources
            .filter((s) => s.version === version)
            .map((s) => ({ finding: i + 1, page: s.page })),
        );
        await db(
          "insert into analysis_sources(workspace_id,version_id,analysis_id,claim_reference) values($1,$2,$3,$4)",
          w,
          version,
          run.id,
          JSON.stringify(refs),
        );
      }
      return run;
    });
    if (!saved) return res.sendStatus(404);
    res.status(201).json({ ...saved, ...report });
  });
  api.get("/", async (req, res) => {
    const { w, uid } = res.locals;
    const offset = z.coerce
      .number()
      .int()
      .min(0)
      .default(0)
      .parse(req.query.offset);
    const rows = await q(
      `select a.id,a.type mode,a.created_at,a.result_json->'documents' documents from analysis_runs a
 where a.workspace_id=$1 and a.user_id=$2 and a.status='completed' and a.result_json ? 'documents'
 and not exists(select from jsonb_array_elements(a.result_json->'documents') x where not exists(
 select from document_versions v join documents d on d.id=v.document_id
 join workspace_members m on m.workspace_id=d.workspace_id and m.user_id=d.owner_id
 join workspaces w on w.id=d.workspace_id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
 where v.id=(x->>'version')::uuid and d.workspace_id=$1 and d.owner_id=$2 and d.deleted_at is null and v.status='completed'))
 order by a.created_at desc,a.id limit 20 offset $3`,
      w,
      uid,
      offset,
    );
    res.json(rows);
  });
  api.get("/:id", async (req, res) => {
    const { w, uid } = res.locals;
    const format = z.enum(["json", "csv"]).optional().parse(req.query.format);
    const [row] = await q(
      "select id,created_at,result_json from analysis_runs where workspace_id=$1 and user_id=$2 and id=$3 and status='completed'",
      w,
      uid,
      z.uuid().parse(req.params.id),
    );
    const report: Report = row?.result_json;
    if (
      !report?.documents?.length ||
      !(await authorized(
        q,
        w,
        uid,
        report.documents.map((d) => d.version),
      ))
    )
      return res.sendStatus(404);
    if (format) res.attachment("docintel-" + row.id + "." + format);
    if (format === "csv") return res.type("text/csv").send(csv(report));
    res.json({ id: row.id, created_at: row.created_at, ...report });
  });
  return api;
}
