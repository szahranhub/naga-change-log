import { db } from "../db.server";
import { ORDERS_GROUP } from "./categories";
import { SHOP_TZ } from "./query.server";

export type Person = {
  name: string; total: number; confirmed: number; likely: number; last: string; byCategory: Record<string, number>;
};

/** "Likely: Ann (collaborator)" -> "Ann". Guesses naming several people are kept apart under "shared". */
function personFrom(actorName: string, type: string): string | null {
  if (type === "staff") return actorName.replace(/ \(via [^)]+\)$/, "");
  const m = /^Likely: (.+)$/.exec(actorName);
  if (!m) return null;
  if (m[1].includes(" or ")) return null;
  return m[1].replace(/ \((collaborator|owner)\)$/, "");
}

/** Everything on the Insights page, for the last `days` days. */
export async function insights(shop: string, days: number) {
  const sql = db();
  const since = sql`now() - ${days + " days"}::interval`;

  const peopleRows = await sql`
    select actor_name, actor_type, category, count(*)::int as n, max(occurred_at) as last
    from naga_log.change_log
    where shop = ${shop} and occurred_at > ${since} and actor_type in ('staff', 'likely')
    group by 1, 2, 3`;
  const people = new Map<string, Person>();
  let shared = 0;
  for (const r of peopleRows) {
    const name = personFrom(r.actor_name as string, r.actor_type as string);
    if (!name) { shared += r.n as number; continue; }
    const p = people.get(name) ?? { name, total: 0, confirmed: 0, likely: 0, last: "", byCategory: {} };
    p.total += r.n as number;
    if (r.actor_type === "staff") p.confirmed += r.n as number; else p.likely += r.n as number;
    p.byCategory[r.category as string] = (p.byCategory[r.category as string] ?? 0) + (r.n as number);
    const last = new Date(r.last).toISOString();
    if (last > p.last) p.last = last;
    people.set(name, p);
  }

  const [totals] = await sql`
    select count(*)::int as total,
           count(*) filter (where actor_type = 'staff_admin')::int as unnamed_staff,
           count(*) filter (where actor_type in ('staff', 'likely'))::int as named,
           count(*) filter (where actor_type = 'app')::int as apps,
           count(*) filter (where actor_type = 'order')::int as orders
    from naga_log.change_log where shop = ${shop} and occurred_at > ${since}`;

  const sources = await sql`
    select case when actor_type = 'order' then ${ORDERS_GROUP} else actor_name end as name,
           max(actor_type) as type, count(*)::int as n
    from naga_log.change_log
    where shop = ${shop} and occurred_at > ${since} and actor_type <> 'pending'
    group by 1 order by n desc limit 15`;

  // When people work: staff and unattributed changes only (apps and orders run around the clock).
  const human = sql`actor_type in ('staff', 'staff_admin', 'likely', 'unknown')`;
  const hours = await sql`
    select extract(hour from occurred_at at time zone ${SHOP_TZ})::int as h, count(*)::int as n
    from naga_log.change_log where shop = ${shop} and occurred_at > ${since} and ${human} group by 1`;
  const weekdays = await sql`
    select extract(isodow from occurred_at at time zone ${SHOP_TZ})::int as d, count(*)::int as n
    from naga_log.change_log where shop = ${shop} and occurred_at > ${since} and ${human} group by 1`;

  const byCategory = await sql`
    select category, count(*)::int as n from naga_log.change_log
    where shop = ${shop} and occurred_at > ${since} group by 1 order by n desc`;

  const topProducts = await sql`
    select coalesce(product_id, resource_id) as id, max(resource_title) as title, count(*)::int as n,
           count(distinct actor_name)::int as people
    from naga_log.change_log
    where shop = ${shop} and occurred_at > ${since} and actor_type <> 'order'
      and category in ('price', 'compare_at_price', 'cost', 'inventory', 'product', 'variant', 'status', 'channel')
    group by 1 order by n desc limit 10`;

  const hourly = Array.from({ length: 24 }, (_, h) => hours.find((r) => r.h === h)?.n ?? 0) as number[];
  const weekly = Array.from({ length: 7 }, (_, i) => weekdays.find((r) => r.d === i + 1)?.n ?? 0) as number[];
  return {
    totals: totals as { total: number; unnamed_staff: number; named: number; apps: number; orders: number },
    people: [...people.values()].sort((a, b) => b.total - a.total),
    shared,
    sources: sources as unknown as Array<{ name: string; type: string; n: number }>,
    hourly, weekly,
    byCategory: byCategory as unknown as Array<{ category: string; n: number }>,
    topProducts: topProducts as unknown as Array<{ id: number | null; title: string | null; n: number; people: number }>,
  };
}
