import { db } from "../db.server";
import { SHOP_TZ } from "./query.server";
export { REASONS } from "./reasons";

/**
 * Why stock moved, worked out from who/what the change was attributed to:
 * sale (an order), return (refund restock or cancelled order), correction (staff), app, unexplained, pending.
 */
export function reasonSql() {
  const sql = db();
  return sql`(case
    when actor_type = 'order' and actor_name like 'Order %' then 'sale'
    when actor_type = 'order' then 'return'
    when actor_type in ('staff', 'staff_admin', 'likely') then 'correction'
    when actor_type = 'app' then 'app'
    when actor_type = 'pending' then 'pending'
    else 'unexplained' end)`;
}

/** Start of the shop-time day for a YYYY-MM-DD string, as a SQL expression. */
function dayStart(date: string) {
  const sql = db();
  return sql`((${date}::date)::timestamp at time zone ${SHOP_TZ})`;
}

export async function trackingStart(shop: string): Promise<Date | null> {
  // Stock differences exist only from when the current stock levels were first recorded.
  const [row] = await db()`
    select coalesce(
      (select min(occurred_at) from naga_log.change_log where shop = ${shop} and category = 'inventory'),
      (select installed_at from naga_log.shops where shop = ${shop})) as t`;
  return row?.t ? new Date(row.t) : null;
}

/** Units and number of movements per reason over a period. */
export async function movementSummary(shop: string, from: string, to: string) {
  const sql = db();
  const rows = await sql`
    select ${reasonSql()} as reason, count(*)::int as n,
           coalesce(sum(delta) filter (where delta < 0), 0)::int as down,
           coalesce(sum(delta) filter (where delta > 0), 0)::int as up
    from naga_log.change_log
    where shop = ${shop} and category = 'inventory'
      and occurred_at >= ${dayStart(from)} and occurred_at < ${dayStart(to)} + interval '1 day'
    group by 1`;
  return rows as unknown as Array<{ reason: string; n: number; down: number; up: number }>;
}

export type Movement = {
  id: number; occurred_at: Date; reason: string; resource_title: string | null; variant_title: string | null; sku: string | null;
  product_id: number | null; old_value: string | null; new_value: string | null; delta: string | null; location: string | null;
  actor_name: string;
};

export async function movements(shop: string, opts: { from: string; to: string; reason?: string; q?: string; minUnits?: number; limit?: number; offset?: number }) {
  const sql = db();
  const parts = [
    sql`shop = ${shop} and category = 'inventory'`,
    sql`occurred_at >= ${dayStart(opts.from)} and occurred_at < ${dayStart(opts.to)} + interval '1 day'`,
  ];
  if (opts.reason === "unexplained_drop") {
    parts.push(sql`${reasonSql()} = 'unexplained' and delta <= ${-(opts.minUnits ?? 1)}`);
  } else if (opts.reason) {
    parts.push(sql`${reasonSql()} = ${opts.reason}`);
  }
  for (const w of (opts.q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5)) {
    parts.push(sql`search_text like ${"%" + w.replace(/[%_\\]/g, (m) => "\\" + m) + "%"}`);
  }
  const where = parts.reduce((a, b) => sql`${a} and ${b}`);
  const limit = opts.limit ?? 50;
  const rows = await sql`
    select id, occurred_at, ${reasonSql()} as reason, resource_title, variant_title, sku, product_id,
           old_value, new_value, delta, location, actor_name
    from naga_log.change_log where ${where}
    order by occurred_at desc, id desc limit ${limit + 1} offset ${opts.offset ?? 0}`;
  return { rows: rows.slice(0, limit) as unknown as Movement[], hasNext: rows.length > limit };
}

export type StockOut = {
  variant_id: number; product_id: number | null; product_title: string | null; variant_title: string | null; sku: string | null;
  out_at: Date | null; back_at: Date | null; current: number | null; before_tracking: boolean;
};

/**
 * Each time a variant ran out (available went to 0 or below) and when it came back.
 * includeBefore: also list variants that were already out when tracking began.
 */
export async function stockOuts(shop: string, from: string, to: string, onlyOpen: boolean, includeBefore: boolean) {
  const sql = db();
  const rows = await sql`
    with moves as (
      select resource_id as variant_id, occurred_at,
             case when old_value ~ '^-?[0-9]+$' then old_value::int end as old_q,
             case when new_value ~ '^-?[0-9]+$' then new_value::int end as new_q
      from naga_log.change_log
      where shop = ${shop} and category = 'inventory' and resource_id is not null),
    seq as (
      select variant_id, occurred_at, edge,
             lead(occurred_at) over (partition by variant_id order by occurred_at) as next_at,
             lead(edge) over (partition by variant_id order by occurred_at) as next_edge
      from (select variant_id, occurred_at,
                   case when old_q > 0 and new_q <= 0 then 'out' when old_q <= 0 and new_q > 0 then 'back' end as edge
            from moves) e
      where edge is not null),
    first_edge as (select distinct on (variant_id) variant_id, edge, occurred_at from seq order by variant_id, occurred_at),
    periods as (
      select variant_id, occurred_at as out_at, case when next_edge = 'back' then next_at end as back_at, false as before_tracking
      from seq where edge = 'out'
      union all
      select variant_id, null, occurred_at, true from first_edge where edge = 'back' and ${includeBefore}
      union all
      select v.variant_id, null, null, true
      from naga_log.variant_snapshots v
      where ${includeBefore} and v.shop = ${shop} and not exists (select 1 from seq s where s.variant_id = v.variant_id)
        and (select sum(i.available) from naga_log.inventory_snapshots i
             where i.shop = v.shop and i.inventory_item_id = v.inventory_item_id) <= 0)
    select p.variant_id, v.product_id, v.product_title, v.variant_title, v.sku, p.out_at, p.back_at, p.before_tracking,
           (select sum(i.available)::int from naga_log.inventory_snapshots i
            where i.shop = ${shop} and i.inventory_item_id = v.inventory_item_id) as current
    from periods p join naga_log.variant_snapshots v on v.shop = ${shop} and v.variant_id = p.variant_id
    where (p.out_at is null or p.out_at < ${dayStart(to)} + interval '1 day')
      and (p.back_at is null or p.back_at >= ${dayStart(from)})
      ${onlyOpen ? sql`and p.back_at is null` : sql``}
    order by (p.back_at is null) desc, p.out_at desc nulls last, v.product_title
    limit 500`;
  return rows as unknown as StockOut[];
}

export type DailyRow = {
  product_id: number; title: string; opening: number; sold: number; returned: number; corrected: number; app: number;
  unexplained: number; closing: number;
};

/** Per product for one shop-time day: opening stock, units sold, returns, adjustments and closing stock. */
export async function dailyReport(shop: string, date: string, includeQuiet: boolean) {
  const sql = db();
  const rows = await sql`
    with inv as (
      select product_id, delta, ${reasonSql()} as reason, occurred_at
      from naga_log.change_log
      where shop = ${shop} and category = 'inventory' and product_id is not null and delta is not null),
    cur as (
      select v.product_id, max(v.product_title) as title, coalesce(sum(i.available), 0)::int as stock
      from naga_log.variant_snapshots v
      left join naga_log.inventory_snapshots i on i.shop = v.shop and i.inventory_item_id = v.inventory_item_id
      where v.shop = ${shop} group by v.product_id),
    later as (select product_id, sum(delta)::int as d from inv where occurred_at >= ${dayStart(date)} + interval '1 day' group by product_id),
    day as (
      select product_id,
             sum(delta)::int as net,
             coalesce(-sum(delta) filter (where reason = 'sale'), 0)::int as sold,
             coalesce(sum(delta) filter (where reason = 'return'), 0)::int as returned,
             coalesce(sum(delta) filter (where reason = 'correction'), 0)::int as corrected,
             coalesce(sum(delta) filter (where reason = 'app'), 0)::int as app,
             coalesce(sum(delta) filter (where reason in ('unexplained', 'pending')), 0)::int as unexplained
      from inv where occurred_at >= ${dayStart(date)} and occurred_at < ${dayStart(date)} + interval '1 day'
      group by product_id)
    select cur.product_id, cur.title,
           (cur.stock - coalesce(later.d, 0) - coalesce(day.net, 0))::int as opening,
           coalesce(day.sold, 0) as sold, coalesce(day.returned, 0) as returned, coalesce(day.corrected, 0) as corrected,
           coalesce(day.app, 0) as app, coalesce(day.unexplained, 0) as unexplained,
           (cur.stock - coalesce(later.d, 0))::int as closing
    from cur left join day on day.product_id = cur.product_id left join later on later.product_id = cur.product_id
    ${includeQuiet ? sql`` : sql`where day.product_id is not null`}
    order by coalesce(day.sold, 0) desc, abs(coalesce(day.net, 0)) desc, cur.title`;
  return rows as unknown as DailyRow[];
}

export function todayInShop(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: SHOP_TZ }).format(new Date());
}

export function daysAgo(n: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: SHOP_TZ }).format(new Date(Date.now() - n * 86400_000));
}
