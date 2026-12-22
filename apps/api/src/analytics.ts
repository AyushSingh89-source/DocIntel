import { Router } from "express";
import { z } from "zod";
import type { Query } from "./app.js";
import type { Timing } from "./retrieval.js";

export function analytics(q: Query) {
  const router = Router({ mergeParams: true });
  router.use((req, res, next) => {
    const start = performance.now();
    const w = (req.params as Record<string, string>).wid;
    const uid = res.locals.uid;
    const resource = req.path.split("/")[1];
    if (
      ["documents", "conversations", "analysis", "search", "ask"].includes(
        resource,
      )
    ) {
      const operation = req.method + " " + resource;
      res.once("finish", () => {
        if (res.statusCode >= 300 || res.locals.failed) return;
        const t: Timing = res.locals.timing ?? {};
        const elapsed = performance.now() - start;
        const hit =
          t.cache === "HIT" ? true : t.cache === "MISS" ? false : null;
        // Only successful scoped requests count. Never log URLs, questions, answers or filenames.
        void q(
          `insert into usage_logs(workspace_id,user_id,operation,latency_ms,cache_hit)
 select m.workspace_id,m.user_id,v.op,v.ms,v.hit from workspace_members m
 join workspaces w on w.id=m.workspace_id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
 cross join (values ($3::text,$4::real,null::boolean),('retrieval',$5::real,$6::boolean)) as v(op,ms,hit)
 where m.workspace_id=$1 and m.user_id=$2 and v.ms is not null`,
          w,
          uid,
          operation,
          elapsed,
          t.ms ?? null,
          hit,
        ).catch(() => console.error("Usage write failed"));
      });
    }
    next();
  });
  router.get("/analytics", async (req, res) => {
    const w = z.uuid().parse((req.params as Record<string, string>).wid);
    const days = Number(
      z.enum(["1", "7", "30", "90"]).default("7").parse(req.query.days),
    );
    const uid = res.locals.uid;
    const [data] = await q(
      `with member as (
 select w.id,w.name,m.user_id from workspaces w join workspace_members m on m.workspace_id=w.id
 join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
 where w.id=$1 and m.user_id=$2
 ), period as (select date_trunc('day',now(),'UTC')-($3::int-1)*interval '1 day' as since),
 logs as materialized (
 select l.operation,l.latency_ms,l.cache_hit,l.created_at from usage_logs l join member m
 on m.id=l.workspace_id and m.user_id=l.user_id where l.created_at>=(select since from period)
 ), owned as materialized (
 select d.id,d.current_version_id from documents d join member m on m.id=d.workspace_id and m.user_id=d.owner_id where d.deleted_at is null
 ), metrics as (
 select case when grouping(operation)=1 then 'API' else operation end operation,count(*)::int requests,
 percentile_cont(array[0.5,0.95,0.99]) within group(order by latency_ms) as percentiles
 from logs where operation<>'retrieval' group by grouping sets ((operation),())
 union all select 'retrieval',count(*)::int,percentile_cont(array[0.5,0.95,0.99]) within group(order by latency_ms) from logs where operation='retrieval'
 ), activity as (
 select (created_at at time zone 'UTC')::date as day,count(*) filter(where operation<>'retrieval')::int requests,
 count(*) filter(where operation='retrieval')::int retrievals,count(*) filter(where cache_hit)::int hits
 from logs group by 1
 ), processing as (
 select extract(epoch from j.completed_at-j.started_at)*1000 as ms from processing_jobs j
 join document_versions v on j.version_id=v.id join owned d on d.id=v.document_id
 where j.status='completed' and j.completed_at>=(select since from period) and j.started_at is not null
 )
 select m.name,now() as measured_at,(select since from period) since,
 (select count(*)::int from owned) as documents,
 (select coalesce(sum(v.size_bytes),0)::float8 from document_versions v join owned d on d.id=v.document_id) bytes,
 (select json_object_agg(s.status,s.n) from (select v.status,count(*) n from document_versions v join owned d on d.current_version_id=v.id group by v.status)s) statuses,
 (select json_agg(metrics order by requests desc) from metrics) metrics,
 (select json_agg(activity order by day) from activity) activity,
 (select count(*)::int from logs where cache_hit) hits,
 (select count(*)::int from logs where not cache_hit) misses,
 (select count(*)::int from processing) processed,
 (select percentile_cont(array[0.5,0.95,0.99]) within group(order by ms) from processing) processing,
 (select count(*)::int from analysis_runs a where a.workspace_id=m.id and a.user_id=m.user_id and a.created_at>=(select since from period)) reports,
 (select count(*)::int from messages msg join conversations c on c.id=msg.conversation_id where c.workspace_id=m.id and c.user_id=m.user_id and msg.role='assistant' and msg.created_at>=(select since from period)) answers
 from member m`,
      w,
      uid,
      days,
    );
    if (!data) return res.sendStatus(404);
    res.json(data);
  });
  return router;
}
