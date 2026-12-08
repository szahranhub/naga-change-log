import { createHash, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { db } from "../db.server";
import { syncShop } from "../lib/sync.server";

export const config = { maxDuration: 60 };

/**
 * Called every 5 minutes by the database scheduler (pg_cron). The secret lives in the database's vault;
 * the app only stores its SHA-256 fingerprint, so it never appears in app settings.
 */
async function authorised(request: Request) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const [row] = await db()`select value from naga_log.settings where key = 'cron_secret_sha256'`;
  if (!row) return false;
  const a = Buffer.from(createHash("sha256").update(token).digest("hex"));
  const b = Buffer.from(String(row.value));
  return a.length === b.length && timingSafeEqual(a, b);
}

async function run(request: Request) {
  if (!(await authorised(request))) return new Response("unauthorized", { status: 401 });
  const shops = await db()`
    select shop from naga_log.shops s
    where exists (select 1 from naga_log.sessions x where x.shop = s.shop and not x.is_online)`;
  const results = [];
  for (const s of shops) {
    try {
      results.push(await syncShop(s.shop, 45_000));
    } catch (err) {
      results.push({ shop: s.shop, notes: [`failed: ${(err as Error).message}`] });
    }
  }
  return Response.json({ ok: true, results });
}

export const loader = ({ request }: LoaderFunctionArgs) => run(request);
export const action = ({ request }: ActionFunctionArgs) => run(request);
