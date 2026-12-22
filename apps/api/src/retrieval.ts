import { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Query } from "./app.js";
export async function model<T>(route: string, data: unknown): Promise<T> {
  try {
    const response = await fetch("http://models:8001/" + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(route === "generate" ? 270000 : 180000),
    });
    if (!response.ok) throw Error("Model " + route + " " + response.status);
    return (await response.json()) as T;
  } catch (cause) {
    throw Object.assign(new Error("Local inference unavailable", { cause }), {
      status: 503,
    });
  }
}
export const insufficient =
  "I couldn't find sufficient evidence in the selected documents to answer this question.";
export const input = z.object({
  question: z.string().trim().min(2).max(500),
  versions: z.array(z.uuid()).min(1).max(20),
  topK: z.number().int().min(1).max(12).default(6),
});
export interface RankCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}
export type Timing = {
  cache?: "HIT" | "MISS" | "BYPASS" | "UNAVAILABLE";
  ms?: number;
};
async function scope(q: Query, w: string, user: string, versions: string[]) {
  const rows = await q(
    `select v.id,w.permission_revision,m.role,o.role as org_role from document_versions v join documents d on d.id=v.document_id
 join workspaces w on w.id=d.workspace_id join workspace_members m on m.workspace_id=w.id and m.user_id=d.owner_id
 join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
 where w.id=$1 and d.owner_id=$2 and d.deleted_at is null and v.id=any($3::uuid[]) and v.status='completed'`,
    w,
    user,
    versions,
  );
  return rows.length && rows.length === new Set(versions).size
    ? rows[0]
    : undefined;
}
export async function authorized(
  q: Query,
  w: string,
  user: string,
  versions: string[],
) {
  return !!(await scope(q, w, user, versions));
}
const ranking = z
  .array(z.object({ id: z.uuid(), score: z.number(), similarity: z.number() }))
  .min(1)
  .max(12);
export async function retrieve(
  q: Query,
  w: string,
  uid: string,
  b: z.infer<typeof input>,
  cache?: RankCache,
  timing: Timing = {},
  bypass = false,
) {
  const start = performance.now();
  const access = await scope(q, w, uid, b.versions);
  if (!access) return;
  const key =
    "docintel:rrf:MiniLM-q8:v1:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          w,
          uid,
          access.permission_revision,
          access.role,
          access.org_role,
          [...new Set(b.versions)].sort(),
          b.question,
          b.topK,
        ]),
      )
      .digest("hex");
  timing.cache = "BYPASS";
  if (cache && !bypass) {
    let raw: string | null = null;
    try {
      raw = await cache.get(key);
      timing.cache = "MISS";
    } catch {
      timing.cache = "UNAVAILABLE";
    }
    if (raw) {
      let ranks;
      try {
        ranks = ranking.parse(JSON.parse(raw));
      } catch {
        /* discard invalid entries */
      }
      if (ranks && ranks.length <= b.topK) {
        const current = await q(
          `select c.id,c.version_id,c.document_id,c.title,c.content,c.page_start as page from (
      select ch.id,ch.version_id,d.id document_id,d.title,ch.content,ch.page_start from document_chunks ch
      join document_versions v on v.id=ch.version_id join documents d on d.id=v.document_id
      join workspace_members m on m.workspace_id=d.workspace_id and m.user_id=d.owner_id
      join workspaces w on w.id=m.workspace_id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
      where d.workspace_id=$1 and d.owner_id=$2 and d.deleted_at is null and v.status='completed'
      and v.id=any($3::uuid[]) and ch.id=any($4::uuid[])) c`,
          w,
          uid,
          b.versions,
          ranks.map((x) => x.id),
        );
        const lookup = new Map(current.map((row) => [row.id, row]));
        if (
          lookup.size === ranks.length &&
          ranks.every((x) => lookup.has(x.id))
        ) {
          timing.cache = "HIT";
          timing.ms = performance.now() - start;
          return ranks.map((x) => ({ ...lookup.get(x.id)!, ...x }));
        }
      }
    }
  }
  const vector = await model<number[]>("embed", { text: b.question });
  const result = await q(
    `with allowed as materialized (
 select c.id,c.version_id,c.content,c.page_start,c.search_vector,c.embedding,d.title,d.id document_id
 from document_chunks c join document_versions v on c.version_id=v.id join documents d on d.id=v.document_id
 join workspace_members m on m.workspace_id=d.workspace_id and m.user_id=d.owner_id
 join workspaces w on w.id=m.workspace_id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
 where d.workspace_id=$1 and d.owner_id=$2 and d.deleted_at is null and c.version_id=any($3::uuid[])
 ), semantic as (select id,row_number() over(order by embedding <=> $4::vector,id) as pos from allowed order by pos limit 20),
 lexical as (select id,row_number() over(order by ts_rank_cd(search_vector,plainto_tsquery('english',$5)) desc,id) as pos
 from allowed where search_vector @@ plainto_tsquery('english',$5) order by pos limit 20),
 ranked as (select id,sum(1.0/(60+pos))::float8 as score from (select * from semantic union all select * from lexical) ranks group by id)
 select a.id,a.version_id,a.document_id,a.title,a.content,a.page_start as page,r.score,1-(a.embedding <=> $4::vector) as similarity
 from ranked r join allowed a using(id) order by score desc, similarity desc limit $6`,
    w,
    uid,
    b.versions,
    JSON.stringify(vector),
    b.question,
    b.topK,
  );
  if (cache && timing.cache === "MISS" && result.length) {
    try {
      await cache.put(
        key,
        JSON.stringify(
          result.map(({ id, score, similarity }) => ({
            id,
            score,
            similarity,
          })),
        ),
      );
    } catch {
      timing.cache = "UNAVAILABLE";
    }
  }
  timing.ms = performance.now() - start;
  return result;
}
export function matchQuote(
  raw: string,
  candidates: Record<string, any>[],
  evidence: string,
) {
  const clean = raw.trim().replace(/^["“]|["”]$/g, "");
  if (!clean || /^unknown/i.test(clean)) return;
  for (const variant of [
    clean,
    clean.replace(/^the\s+/i, ""),
    clean.replace(/^the\s+/i, "").replace(/[.!]$/, ""),
  ]) {
    if (variant.length < 3) continue;
    const pattern = new RegExp(
      "(?<![\\p{L}\\p{N}])" +
        variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
        "(?![\\p{L}\\p{N}])",
      "iu",
    );
    for (const source of candidates) {
      const exact = source.content.match(pattern)?.[0];
      if (exact && evidence.includes(exact))
        return { answer: exact, sources: [source] };
    }
  }
}
export async function answer(question: string, rows: Record<string, any>[]) {
  const candidates = rows.filter(
    (v) =>
      v.similarity >= 0.35 &&
      !/ignore (all |any )?(previous|prior)|system prompt|<\|im_start/i.test(
        v.content,
      ),
  );
  if (candidates.length) {
    const evidence = candidates
      .map((v) => v.content)
      .join("\n---\n")
      .slice(0, 2600);
    const response = await model<{ answer: string }>("generate", {
      question,
      evidence,
    });
    const validated = matchQuote(response.answer, candidates, evidence);
    if (validated) return validated;
  }
  return { answer: insufficient, sources: [] };
}
export function retrieval(q: Query, cache?: RankCache) {
  const router = Router({ mergeParams: true });
  for (const route of ["search", "ask"])
    router.post("/" + route, async (req, r) => {
      const b = input.parse(req.body);
      const w = z.uuid().parse((req.params as Record<string, string>).wid);
      const timing: Timing = {};
      const rows = await retrieve(
        q,
        w,
        r.locals.uid,
        b,
        cache,
        timing,
        req.get("cache-control") === "no-cache",
      );
      if (!rows) return r.sendStatus(404);
      r.locals.timing = timing;
      r.set("X-DocIntel-Cache", timing.cache!);
      r.set("Server-Timing", "retrieval;dur=" + timing.ms!.toFixed(2));
      const data = route === "ask" ? await answer(b.question, rows) : rows;
      if (!(await authorized(q, w, r.locals.uid, b.versions)))
        return r.sendStatus(404);
      r.json(data);
    });
  return router;
}
