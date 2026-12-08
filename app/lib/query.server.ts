import { db } from "../db.server";
import { CATEGORIES, PAGE_SIZE } from "./categories";

export { CATEGORIES, PAGE_SIZE };

export const SHOP_TZ = process.env.SHOP_TIMEZONE || "Africa/Cairo";
export type LogFilters = { q: string; cats: string[]; actor: string; from: string; to: string; page: number; showHidden: boolean; hidden: string[] };

export function parseFilters(url: URL): LogFilters {
  const p = url.searchParams;
  const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  return {
    q: (p.get("q") ?? "").trim().slice(0, 100),
    cats: (p.get("cat") ?? "").split(",").filter((c) => c in CATEGORIES),
    actor: (p.get("who") ?? "").slice(0, 200),
    from: date(p.get("from")),
    to: date(p.get("to")),
    page: Math.max(1, Number(p.get("page")) || 1),
    showHidden: p.get("all") === "1",
    hidden: [],
  };
}

function where(shop: string, f: LogFilters) {
  const sql = db();
  const parts = [sql`shop = ${shop}`];
  if (f.cats.length) parts.push(sql`category = any(${f.cats})`);
  if (f.actor) parts.push(sql`actor_name = ${f.actor}`);
  else if (!f.showHidden && f.hidden.length) parts.push(sql`actor_name <> all(${f.hidden})`);
  if (f.from) parts.push(sql`occurred_at >= (${f.from}::date)::timestamp at time zone ${SHOP_TZ}`);
  if (f.to) parts.push(sql`occurred_at < (${f.to}::date + 1)::timestamp at time zone ${SHOP_TZ}`);
  for (const word of f.q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5)) {
    parts.push(sql`search_text like ${"%" + word.replace(/[%_\\]/g, (m) => "\\" + m) + "%"}`);
  }
  return parts.reduce((acc, part) => sql`${acc} and ${part}`);
}

export type LogRow = {
  id: number; occurred_at: Date; category: string; action: string; resource_type: string;
  resource_id: number | null; product_id: number | null; resource_title: string | null; variant_title: string | null;
  sku: string | null; field: string | null; old_value: string | null; new_value: string | null; delta: string | null;
  location: string | null; actor_type: string; actor_name: string; actor_email: string | null; origin: string;
  details: Record<string, unknown> | null;
};

export async function queryLog(shop: string, f: LogFilters, limit = PAGE_SIZE, offset = (f.page - 1) * PAGE_SIZE) {
  const sql = db();
  const w = where(shop, f);
  const rows = (await sql`
    select id, occurred_at, category, action, resource_type, resource_id, product_id, resource_title, variant_title, sku,
           field, old_value, new_value, delta, location, actor_type, actor_name, actor_email, origin, details
    from naga_log.change_log where ${w}
    order by occurred_at desc, id desc limit ${limit + 1} offset ${offset}`) as unknown as LogRow[];
  const hasNext = rows.length > limit;
  return { rows: rows.slice(0, limit), hasNext };
}

export async function getEntry(shop: string, id: number) {
  const [row] = await db()`select * from naga_log.change_log where shop = ${shop} and id = ${id}`;
  if (!row) return null;
  const related = await db()`
    select id, occurred_at, category, action, field, old_value, new_value, delta, actor_name, actor_type, variant_title
    from naga_log.change_log
    where shop = ${shop} and id <> ${id}
      and ((${row.product_id}::bigint is not null and product_id = ${row.product_id})
        or (${row.product_id}::bigint is null and resource_type = ${row.resource_type} and resource_id = ${row.resource_id}))
    order by occurred_at desc limit 10`;
  return { row: row as unknown as LogRow & { event_id: number | null }, related: related as unknown as LogRow[] };
}

export async function filterOptions(shop: string) {
  const sql = db();
  const actors = await sql`
    select actor_name, max(actor_type) as actor_type, count(*)::int as n from naga_log.change_log
    where shop = ${shop} and actor_type <> 'pending' group by actor_name order by n desc limit 100`;
  return { actors: actors.map((a) => ({ name: a.actor_name as string, type: a.actor_type as string, n: a.n as number })) };
}
