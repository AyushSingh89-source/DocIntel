import { analysis } from "./analysis.js";
import { chat } from "./chat.js";
import { retrieval, type RankCache } from "./retrieval.js";
import { analytics } from "./analytics.js";
import { library, type Store } from "./library.js";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import cookies from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import argon from "argon2";
import { z } from "zod";

export type Query = (
  sql: string,
  ...args: unknown[]
) => Promise<Record<string, any>[]>;
export type Transaction = <T>(fn: (q: Query) => Promise<T>) => Promise<T>;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const email = z
  .email()
  .max(254)
  .transform((s) => s.toLowerCase());
const password = z.string().min(12).max(128);
const credentials = z.object({ email, password });
const token = z.string().regex(/^[a-f0-9]{64}$/);
const path = "/api/v1/auth";

export function createApp(
  q: Query,
  tx: Transaction,
  key: Uint8Array,
  origin: string,
  mail: (email: string, purpose: string, code: string) => Promise<void>,
  store?: Store,
  cache?: RankCache,
) {
  if (key.length < 32) throw Error("Short signing key");
  const app = express(),
    api = express.Router();
  app.use(helmet(), cookies());
  app.use("/api/v1", (_, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/health/live", (_, r) => r.sendStatus(200));
  app.get("/health/ready", async (_, r) => {
    try {
      await q("select 1");
      r.sendStatus(200);
    } catch {
      r.sendStatus(503);
    }
  });
  app.use("/api/v1", api);
  api.use((req, r, next) => {
    if (req.method !== "GET" && req.get("origin") !== origin)
      return r.sendStatus(403);
    next();
  });
  api.use(
    "/auth",
    rateLimit({
      windowMs: 60000,
      limit: 30,
      standardHeaders: "draft-7",
      legacyHeaders: false,
    }),
  );
  api.use(express.json({ limit: "16kb", inflate: false }));
  const dummyHash = argon.hash(randomBytes(32), { type: argon.argon2id });
  async function issue(db: Query, user: string, purpose: string) {
    const code = randomBytes(32).toString("hex");
    await db("select id from users where id=$1 for update", user);
    await db(
      "update auth_tokens set consumed_at=now() where user_id=$1 and purpose=$2 and consumed_at is null",
      user,
      purpose,
    );
    await db(
      "insert into auth_tokens(user_id,purpose,token_hash,expires_at) values($1,$2,$3,now()+interval '30 minutes')",
      user,
      purpose,
      digest(code),
    );
    return code;
  }
  api.post("/auth/register", async (req, r) => {
    const b = credentials
      .extend({ name: z.string().trim().min(1).max(80) })
      .parse(req.body);
    const hash = await argon.hash(b.password, { type: argon.argon2id });
    const code = await tx(async (db) => {
      const [user] = await db(
        "insert into users(email,name,password_hash) values($1,$2,$3) on conflict do nothing returning id",
        b.email,
        b.name,
        hash,
      );
      if (!user) return;
      const [org] = await db(
        "insert into organizations(name,slug,owner_id) values('Personal',$1,$2) returning id",
        randomUUID(),
        user.id,
      );
      await db(
        "insert into organization_members(organization_id,user_id,role) values($1,$2,'owner')",
        org.id,
        user.id,
      );
      const [space] = await db(
        "insert into workspaces(organization_id,name,created_by) values($1,'My workspace',$2) returning id",
        org.id,
        user.id,
      );
      await db(
        "insert into workspace_members(workspace_id,user_id,role) values($1,$2,'owner')",
        space.id,
        user.id,
      );
      return issue(db, user.id, "verify");
    });
    if (code) await mail(b.email, "verify", code);
    r.sendStatus(202);
  });
  for (const [route, purpose] of [
    ["forgot-password", "reset"],
    ["resend-verification", "verify"],
  ]) {
    api.post("/auth/" + route, async (req, r) => {
      const address = email.parse(req.body?.email);
      const [user] = await q(
        "select id from users where email=$1 and disabled_at is null and (email_verified_at is null)=$2",
        address,
        purpose === "verify",
      );
      if (user)
        await mail(
          address,
          purpose,
          await tx((db) => issue(db, user.id, purpose)),
        );
      r.sendStatus(202);
    });
  }
  for (const [route, purpose] of [
    ["verify-email", "verify"],
    ["reset-password", "reset"],
  ]) {
    api.post("/auth/" + route, async (req, r) => {
      const code = token.parse(req.body?.token);
      const newPassword =
        purpose === "reset" ? password.parse(req.body.password) : null;
      const ok = await tx(async (db) => {
        const [owner] = await db(
          `select u.id from users u join auth_tokens t on t.user_id=u.id
          where t.token_hash=$1 and t.purpose=$2 and t.expires_at>now() and t.consumed_at is null
          and u.disabled_at is null for update of u`,
          digest(code),
          purpose,
        );
        if (!owner) return false;
        const [row] = await db(
          "update auth_tokens set consumed_at=now() where token_hash=$1 and purpose=$2 and expires_at>now() and consumed_at is null returning user_id",
          digest(code),
          purpose,
        );
        if (!row) return false;
        if (newPassword) {
          const hash = await argon.hash(newPassword, { type: argon.argon2id });
          await db(
            "update users set password_hash=$1 where id=$2",
            hash,
            row.user_id,
          );
          await db(
            "update sessions set revoked_at=now() where user_id=$1",
            row.user_id,
          );
          await db(
            "update auth_tokens set consumed_at=now() where user_id=$1 and purpose='reset'",
            row.user_id,
          );
        } else
          await db(
            "update users set email_verified_at=now() where id=$1",
            row.user_id,
          );
        return true;
      });
      r.sendStatus(ok ? 204 : 400);
    });
  }
  const cookie = {
    httpOnly: true,
    secure: origin.startsWith("https:"),
    sameSite: "strict" as const,
    path,
  };
  async function pair(db: Query, user: string, sid: string) {
    const sign = (kind: string, ttl: string) =>
      new SignJWT({ sid })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(user)
        .setAudience(kind)
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime(ttl)
        .sign(key);
    const refresh = await sign("refresh", "7d");
    await db(
      "insert into refresh_tokens(session_id,token_hash,family_id,expires_at) values($1,$2,$1,now()+interval '7 days')",
      sid,
      digest(refresh),
    );
    return { refresh, accessToken: await sign("access", "15m") };
  }
  async function read(raw: unknown, audience: string) {
    if (typeof raw !== "string") return;
    try {
      return (await jwtVerify(raw, key, { audience, algorithms: ["HS256"] }))
        .payload;
    } catch {
      return;
    }
  }
  api.post("/auth/login", async (req, r) => {
    const b = credentials.parse(req.body);
    const [user] = await q(
      "select * from users where email=$1 and disabled_at is null and email_verified_at is not null",
      b.email,
    );
    const valid = await argon.verify(
      user?.password_hash ?? (await dummyHash),
      b.password,
    );
    if (!user || !valid) return r.sendStatus(401);
    const result = await tx(async (db) => {
      if (
        !(
          await db(
            "select id from users where id=$1 and password_hash=$2 and disabled_at is null and email_verified_at is not null for update",
            user.id,
            user.password_hash,
          )
        ).length
      )
        return;
      const [session] = await db(
        "insert into sessions(user_id,device_info,expires_at) values($1,$2,now()+interval '7 days') returning id",
        user.id,
        req.get("user-agent")?.slice(0, 200) ?? null,
      );
      await db(
        "insert into audit_logs(user_id,action,resource_type,resource_id) values($1,'session.created','session',$2)",
        user.id,
        session.id,
      );
      return pair(db, user.id, session.id);
    });
    if (!result) return r.sendStatus(401);
    r.cookie("refresh", result.refresh, { ...cookie, maxAge: 604800000 }).json({
      accessToken: result.accessToken,
    });
  });
  const active =
    "select s.id,u.system_role from sessions s join users u on u.id=s.user_id where s.id=$1 and s.user_id=$2 and s.revoked_at is null and s.expires_at>now() and u.disabled_at is null";
  api.post("/auth/refresh", async (req, r) => {
    const raw = req.cookies.refresh,
      p = await read(raw, "refresh");
    if (!p?.sub || typeof p.sid !== "string") return r.sendStatus(401);
    const result = await tx(async (db) => {
      if (!(await db(active + " for update of s", p.sid, p.sub)).length) return;
      const rows = await db(
        "update refresh_tokens set revoked_at=now() where token_hash=$1 and session_id=$2 and revoked_at is null and expires_at>now() returning id",
        digest(raw),
        p.sid,
      );
      if (!rows.length) {
        await db("update sessions set revoked_at=now() where id=$1", p.sid);
        await db(
          "insert into audit_logs(user_id,action,resource_type,resource_id) values($1,'session.refresh_reuse','session',$2)",
          p.sub,
          p.sid,
        );
        return;
      }
      return pair(db, String(p.sub), String(p.sid));
    });
    if (!result) return r.sendStatus(401);
    r.cookie("refresh", result.refresh, cookie).json({
      accessToken: result.accessToken,
    });
  });
  api.use(async (req, r, next) => {
    const p = await read(
      req.get("authorization")?.match(/^Bearer (.+)$/)?.[1],
      "access",
    );
    if (!p) return r.sendStatus(401);
    const [session] = await q(active, p.sid, p.sub);
    if (!session) return r.sendStatus(401);
    Object.assign(r.locals, {
      uid: p.sub,
      sid: p.sid,
      role: session.system_role,
    });
    next();
  });
  api.get("/workspaces", async (_, r) =>
    r.json(
      await q(
        "select w.id,w.name,m.role from workspaces w join workspace_members m on m.workspace_id=w.id join organization_members o on o.organization_id=w.organization_id and o.user_id=m.user_id where m.user_id=$1",
        r.locals.uid,
      ),
    ),
  );
  api.get("/admin/users", async (_, r) => {
    if (r.locals.role !== "admin") return r.sendStatus(403);
    r.json(
      await q(
        "select id,name,email,system_role from users order by id limit 50",
      ),
    );
  });
  api.get("/auth/sessions", async (_, r) =>
    r.json(
      await q(
        "select id,device_info,created_at,expires_at from sessions where user_id=$1 and revoked_at is null and expires_at>now()",
        r.locals.uid,
      ),
    ),
  );
  api.delete("/auth/sessions/:id", async (req, r) => {
    await q(
      "update sessions set revoked_at=now() where user_id=$1 and id=$2",
      r.locals.uid,
      z.uuid().parse(req.params.id),
    );
    r.sendStatus(204);
  });
  for (const route of ["logout", "logout-all"])
    api.post("/auth/" + route, async (_, r) => {
      await q(
        "update sessions set revoked_at=now() where user_id=$1 and ($2 or id=$3)",
        r.locals.uid,
        route === "logout-all",
        r.locals.sid,
      );
      r.clearCookie("refresh", cookie).sendStatus(204);
    });
  api.use(
    "/workspaces/:wid",
    rateLimit({
      windowMs: 60000,
      limit: 20,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      keyGenerator: (_, r) => r.locals.uid,
      skip: (req) =>
        req.method !== "POST" ||
        !/^\/(ask|conversations|analysis|documents(?:\/[^/]+\/versions)?)\/?$/i.test(
          req.path,
        ),
    }),
  );
  api.use("/workspaces/:wid", analytics(q));
  if (store) api.use("/workspaces/:wid/documents", library(q, tx, store));
  api.use("/workspaces/:wid", retrieval(q, cache));
  api.use("/workspaces/:wid/conversations", chat(q, tx, cache));
  api.use("/workspaces/:wid/analysis", analysis(q, tx));
  const errors: ErrorRequestHandler = (err, _, r, next) => {
    if (err.name === "MulterError" || err.code === "23503")
      return void r.sendStatus(err.code === "LIMIT_FILE_SIZE" ? 413 : 400);
    if (r.headersSent) return next(err);
    if (err.status === 415) return void r.sendStatus(415);
    if (
      err.status === 503 ||
      ["ECONNREFUSED", "ECONNRESET", "57P01", "57P03", "53300"].includes(
        err.code,
      )
    )
      return void r.sendStatus(503);
    const status =
      err instanceof z.ZodError || err.status === 400
        ? 400
        : err.status === 413
          ? 413
          : 500;
    if (status === 500)
      console.error(JSON.stringify({ error: err.name, code: err.code }));
    r.sendStatus(status);
  };
  app.use(errors);
  return app;
}
