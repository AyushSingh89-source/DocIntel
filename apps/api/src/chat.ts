import { Router } from "express";
import { z } from "zod";
import type { Query, Transaction } from "./app.js";
import {
  authorized,
  input,
  retrieve,
  answer,
  type RankCache,
  type Timing,
} from "./retrieval.js";

// Recheck every pinned version, including when reopening an old thread.
const visible = `from conversations c where c.workspace_id=$1 and c.user_id=$2
and exists(select from conversation_documents where conversation_id=c.id)
and not exists(
 select from conversation_documents cd where cd.conversation_id=c.id and not exists(
 select from document_versions v join documents d on d.id=v.document_id
 join workspace_members m on m.workspace_id=d.workspace_id and m.user_id=d.owner_id
 join workspaces w on w.id=m.workspace_id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id
 where v.id=cd.version_id and v.status='completed' and d.workspace_id=$1 and d.owner_id=$2 and d.deleted_at is null))`;

async function thread(q: Query, w: string, user: string, id: string) {
  const [row] = await q(
    `select c.id,c.title,
 (select json_agg(json_build_object('version_id',v.id,'id',d.id,'title',d.title,'version_number',v.version_number,'mime_type',v.mime_type) order by d.title)
 from conversation_documents cd join document_versions v on v.id=cd.version_id join documents d on d.id=v.document_id where cd.conversation_id=c.id) documents,
 coalesce((select json_agg(json_build_object('id',m.id,'role',m.role,'content',m.content,'sources',
 coalesce((select json_agg(json_build_object('version',s.version_id,'page',s.page_number,'quote',s.quote)) from source_citations s where s.message_id=m.id),'[]')) order by m.created_at,m.role desc)
 from messages m where m.conversation_id=c.id),'[]') messages ${visible} and c.id=$3`,
    w,
    user,
    id,
  );
  return row;
}
export function chat(q: Query, tx: Transaction, cache?: RankCache) {
  const router = Router({ mergeParams: true });
  router.use((req, r, next) => {
    r.locals.w = z.uuid().parse((req.params as Record<string, string>).wid);
    next();
  });
  router.get("/", async (req, r) => {
    const offset = z.coerce
      .number()
      .int()
      .min(0)
      .max(1000000)
      .default(0)
      .parse(req.query.offset);
    r.json(
      await q(
        "select c.id,c.title " +
          visible +
          " order by c.updated_at desc,c.id limit 25 offset $3",
        r.locals.w,
        r.locals.uid,
        offset,
      ),
    );
  });
  router.get("/:id", async (req, r) => {
    const data = await thread(
      q,
      r.locals.w,
      r.locals.uid,
      z.uuid().parse(req.params.id),
    );
    if (!data) return r.sendStatus(404);
    r.json(data);
  });
  router.post("/", async (req, r) => {
    const { uid, w } = r.locals;
    const b = input
      .extend({ conversation: z.uuid().optional() })
      .parse(req.body);
    const previous = b.conversation
      ? await thread(q, w, uid, b.conversation)
      : undefined;
    if (
      b.conversation &&
      (!previous ||
        previous.documents.length !== b.versions.length ||
        previous.documents.some(
          (d: { version_id: string }) => !b.versions.includes(d.version_id),
        ))
    )
      return r.sendStatus(404);
    if (new Set(b.versions).size !== b.versions.length)
      return r.sendStatus(400);
    if (!(await authorized(q, w, uid, b.versions))) return r.sendStatus(404);
    r.type("application/x-ndjson");
    const emit = (event: object) => r.write(JSON.stringify(event) + "\n");
    emit({ status: "Searching selected versions…" });
    try {
      const prior = previous?.messages.at(-2)?.content;
      const question =
        prior &&
        /\b(it|its|that|they|those|this|them|there)\b|^(and|what about)\b/i.test(
          b.question,
        )
          ? prior.slice(0, 250) + "\nFollow-up: " + b.question
          : b.question;
      const timing: Timing = {};
      const rows = await retrieve(q, w, uid, { ...b, question }, cache, timing);
      if (!rows) throw Error("Scope changed");
      emit({ status: "Checking evidence with the local model…" });
      const result = await answer(question, rows);
      const id = await tx(async (db) => {
        await db(
          "select d.id from documents d join document_versions v on v.document_id=d.id where v.id=any($1::uuid[]) order by d.id for share of d",
          b.versions,
        );
        if (!(await authorized(db, w, uid, b.versions)))
          throw Error("Scope changed");
        let id = b.conversation;
        if (!id) {
          const [created] = await db(
            "insert into conversations(workspace_id,user_id,title) values($1,$2,$3) returning id",
            w,
            uid,
            b.question.slice(0, 90),
          );
          id = created.id;
          for (const version of b.versions)
            await db(
              "insert into conversation_documents(workspace_id,conversation_id,version_id) values($1,$2,$3)",
              w,
              id,
              version,
            );
        } else {
          await db("select id from conversations where id=$1 for update", id);
          const current = await thread(db, w, uid, id);
          if (!current || current.messages.length !== previous?.messages.length)
            throw Error("Thread changed");
        }
        await db(
          "insert into messages(workspace_id,conversation_id,role,content,status) values($1,$2,'user',$3,'completed')",
          w,
          id,
          b.question,
        );
        const [message] = await db(
          "insert into messages(workspace_id,conversation_id,role,content,status,model) values($1,$2,'assistant',$3,'completed','Qwen2.5-0.5B') returning id",
          w,
          id,
          result.answer,
        );
        await db(
          "insert into retrieval_metrics(message_id,retrieval_ms,candidate_count,top_k,model) values($1,$2,$3,$4,'MiniLM-L6-v2-q8')",
          message.id,
          timing.ms,
          rows.length,
          b.topK,
        );
        for (const s of result.sources)
          await db(
            "insert into source_citations(conversation_id,message_id,version_id,chunk_id,page_number,quote,relevance_score) values($1,$2,$3,$4,$5,$6,$7)",
            id,
            message.id,
            s.version_id,
            s.id,
            s.page,
            result.answer,
            s.score,
          );
        await db(
          "update conversations set updated_at=clock_timestamp() where id=$1",
          id,
        );
        return id!;
      });
      const data = await thread(q, w, uid, id);
      if (!data) throw Error("Scope changed");
      r.locals.timing = timing;
      for (const delta of result.answer.match(/.{1,48}/gs) ?? [])
        emit({ delta });
      emit({ thread: data });
    } catch (e) {
      r.locals.failed = true;
      console.error("Chat failed", (e as Error).message);
      emit({
        error:
          "Could not finish this turn. Check access and reopen the conversation.",
      });
    }
    r.end();
  });
  return router;
}
