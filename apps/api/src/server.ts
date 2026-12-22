import { storage, purge } from "./library.js";
import pg from "pg";
import { Redis } from "ioredis";
import { readFile } from "node:fs/promises";
import express from "express";
import { resolve } from "node:path";
import nodemailer from "nodemailer";
import { randomBytes } from "node:crypto";
import { createApp, type Query, type Transaction } from "./app.js";
const env = process.env;
if (
  env.NODE_ENV === "production" &&
  (!env.JWT_SECRET ||
    !env.ORIGIN?.startsWith("https://") ||
    !env.STORAGE_SECRET ||
    env.STORAGE_SECRET === "local_storage_only" ||
    env.PGPASSWORD === "local_dev_only" ||
    !env.SMTP_URL)
)
  throw Error("Configure production secrets, SMTP and HTTPS origin");
const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
  statement_timeout: 30000,
});
pool.on("error", (e) =>
  console.error(
    JSON.stringify({ event: "idle_database_connection_failed", name: e.name }),
  ),
);
await pool.query(
  await readFile("packages/database/migrations/002_analytics.sql", "utf8"),
);
const redis = env.CACHE_URL
  ? new Redis(env.CACHE_URL, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: 300,
      connectTimeout: 1000,
      retryStrategy: () => 5000,
    })
  : undefined;
redis?.on("error", () => console.warn("Retrieval cache unavailable"));
const ttl = Math.min(
  3600,
  Math.max(1, Math.floor(Number(env.CACHE_TTL_SECONDS) || 300)),
);
const query =
  (client: pg.Pool | pg.PoolClient): Query =>
  async (sql, ...args) =>
    (await client.query(sql, args)).rows;
const tx: Transaction = async (fn) => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const result = await fn(query(c));
    await c.query("commit");
    return result;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
};
const smtp = nodemailer.createTransport(env.SMTP_URL ?? "smtp://mailpit:1025");
const store = await storage(env.STORAGE_SECRET!);
let purging = false;
setInterval(
  async () => {
    if (purging) return;
    purging = true;
    try {
      for (const row of await query(pool)(
        "select payload from outbox_events where event_type='purge' order by attempts,created_at limit 50",
      ))
        await purge(query(pool), store, row.payload.key).catch(async () => {
          await query(pool)(
            "update outbox_events set attempts=attempts+1 where event_type='purge' and payload->>'key'=$1",
            row.payload.key,
          );
          console.warn("Object cleanup deferred");
        });
    } catch {
      console.error("Object cleanup pending");
    } finally {
      purging = false;
    }
  },
  Math.max(3000, Number(env.PURGE_INTERVAL_MS) || 60000),
).unref();
const app = createApp(
  query(pool),
  tx,
  env.JWT_SECRET ? Buffer.from(env.JWT_SECRET) : randomBytes(32),
  env.ORIGIN ?? "http://localhost:4000",
  async (to, purpose, code) => {
    await smtp.sendMail({
      from: "DocIntel <accounts@docintel.test>",
      to,
      subject:
        purpose === "verify" ? "Verify your email" : "Reset your password",
      text: "Your single-use DocIntel code expires in 30 minutes.\n" + code,
    });
  },
  store,
  redis
    ? {
        get: (key) => redis.get(key),
        put: async (key, value) => {
          await redis.set(key, value, "EX", ttl);
        },
      }
    : undefined,
);
app.use(express.static("apps/web/dist"));
app.get(
  /^\/(login|register|dashboard|chat|analysis|analytics|verify-email|forgot-password|reset-password|resend-verification)$/,
  (_, r) => r.sendFile(resolve("apps/web/dist/index.html")),
);
const server = app.listen(4000);
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () =>
    server.close(() => {
      redis?.disconnect();
      void pool.end();
    }),
  );
