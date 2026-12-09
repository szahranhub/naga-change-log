import { db } from "../db.server";
import { CATEGORIES, ORDERS_GROUP, PAGE_SIZE } from "./categories";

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

/** SQL that leaves out the hidden sources; the orders group stands for every order, refund and cancellation. */
export function notHidden(hidden: string[], prefix = "") {
  const sql = db();
  const names = hidden.filter((h) => h !== ORDERS_GROUP);
  const col = (c: string) => sql(`${prefix}${c}`);
  const parts = [];
  if (names.length) parts.push(sql`${col("actor_name")} <> all(${names})`);
  if (hidden.includes(ORDERS_GROUP)) parts.push(sql`${col("actor_type")} <> 'order'`);
  return parts;
}

/** A person's name also finds their "Likely: name" and "name (via App)" entries. */
export function actorMatch(actor: string) {
  const sql = db();
  if (actor === ORDERS_GROUP) return sql`actor_type = 'order'`;
  const esc = actor.replace(/[\\%_]/g, "\\$&");
  return sql`(actor_name = ${actor} or actor_name = ${"Likely: " + actor}
    or actor_name like ${esc + " (via %"} or actor_name like ${"Likely: " + esc + " (%"})`;
}

export const SUMMARY_PERIODS = { "24h": 1, "7d": 7, "30d": 30 } as const;
export type SummaryPeriod = keyof typeof SUMMARY_PERIODS;

/** What one person (or source) did in the last 24 hours, 7 days or 30 days. */
export async function personSummary(shop: string, actor: string, period: SummaryPeriod) {
  const sql = db();
  const days = SUMMARY_PERIODS[period];
  const base = sql`shop = ${shop} and occurred_at > now() - ${days + " days"}::interval and ${actorMatch(actor)}`;
  const [totals] = await sql`
    select count(*)::int as total, count(distinct coalesce(product_id, resource_id))::int as items,
           min(occurred_at) as first, max(occurred_at) as last
    from naga_log.change_log where ${base}`;
  const byCategory = await sql`
    select category, count(*)::int as n,
      count(*) filter (where delta::numeric > 0)::int as up_n,
      count(*) filter (where delta::numeric < 0)::int as down_n,
      coalesce(sum(delta::numeric) filter (where delta::numeric > 0), 0)::float as up_sum,
      coalesce(sum(delta::numeric) filter (where delta::numeric < 0), 0)::float as down_sum
    from naga_log.change_log where ${base} group by category order by n desc`;
  const top = await sql`
    select coalesce(product_id, resource_id) as id, max(resource_title) as title, count(*)::int as n
    from naga_log.change_log where ${base} group by 1 order by n desc limit 5`;
  const hourly = period === "24h";
  const step = hourly ? sql`interval '1 hour'` : sql`interval '1 day'`;
  const unit = hourly ? sql`'hour'` : sql`'day'`;
  const span = hourly ? sql`interval '23 hours'` : sql`${(days - 1) + " days"}::interval`;
  const timeline = await sql`
    with b as (select generate_series(date_trunc(${unit}, now() at time zone ${SHOP_TZ}) - ${span},
                                      date_trunc(${unit}, now() at time zone ${SHOP_TZ}), ${step}) as t)
    select to_char(b.t, ${hourly ? "HH24" : "DD Mon"}) as label, count(c.id)::int as n
    from b left join naga_log.change_log c
      on c.shop = ${shop}
      and date_trunc(${unit}, c.occurred_at at time zone ${SHOP_TZ}) = b.t
      and ${actorMatch(actor)}
    group by b.t order by b.t`;
  return {
    totals: totals as { total: number; items: number; first: string | null; last: string | null },
    byCategory: byCategory as unknown as Array<{ category: string; n: number; up_n: number; down_n: number; up_sum: number; down_sum: number }>,
    top: top as unknown as Array<{ id: number | null; title: string | null; n: number }>,
    timeline: timeline as unknown as Array<{ label: string; n: number }>,
  };
}

function where(shop: string, f: LogFilters) {
  const sql = db();
  const parts = [sql`shop = ${shop}`];
  if (f.cats.length) parts.push(sql`category = any(${f.cats})`);
  if (f.actor === ORDERS_GROUP) parts.push(sql`actor_type = 'order'`);
  else if (f.actor) parts.push(actorMatch(f.actor));
  else if (!f.showHidden && f.hidden.length) parts.push(...notHidden(f.hidden));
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
    select case when actor_type = 'order' then ${ORDERS_GROUP} else actor_name end as actor_name,
           max(actor_type) as actor_type, count(*)::int as n from naga_log.change_log
    where shop = ${shop} and actor_type <> 'pending'
    group by 1 order by n desc limit 100`;
  return { actors: actors.map((a) => ({ name: a.actor_name as string, type: a.actor_type as string, n: a.n as number })) };
}
