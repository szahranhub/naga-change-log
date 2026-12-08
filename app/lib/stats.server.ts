import { db } from "../db.server";
import { SHOP_TZ, notHidden } from "./query.server";
import { ORDERS_GROUP } from "./categories";
import { HISTORY_DAYS } from "./history";

/** Figures for the Home page. */
export async function homeStats(shop: string, hidden: string[]) {
  const sql = db();
  const clauses = notHidden(hidden);
  const visible = clauses.length ? clauses.reduce((a, c) => sql`${a} and ${c}`, sql``) : sql``;
  const [totals] = await sql`
    select
      count(*) filter (where occurred_at >= date_trunc('day', now() at time zone ${SHOP_TZ}) at time zone ${SHOP_TZ})::int as today,
      count(*) filter (where occurred_at > now() - interval '7 days')::int as week,
      count(*) filter (where occurred_at > now() - interval '7 days' and category in ('price', 'compare_at_price'))::int as price_week,
      count(*) filter (where occurred_at > now() - interval '7 days' and category = 'inventory')::int as stock_week,
      coalesce(sum(delta) filter (where occurred_at > now() - interval '7 days' and category = 'inventory'), 0)::int as stock_net_week,
      count(*) filter (where occurred_at > now() - interval '7 days' and category in ('status', 'channel'))::int as status_week,
      count(*)::int as total
    from naga_log.change_log where shop = ${shop} ${visible}`;

  const daily = await sql`
    with days as (
      select generate_series(
        (date_trunc('day', now() at time zone ${SHOP_TZ}) - interval '13 days')::date,
        (date_trunc('day', now() at time zone ${SHOP_TZ}))::date, interval '1 day')::date as d)
    select to_char(days.d, 'DD Mon') as label, count(c.id)::int as n
    from days left join naga_log.change_log c
      on c.shop = ${shop} and (c.occurred_at at time zone ${SHOP_TZ})::date = days.d ${notHidden(hidden, "c.").reduce((a, c) => sql`${a} and ${c}`, sql``)}
    group by days.d order by days.d`;

  const topActors = await sql`
    select case when actor_type = 'order' then ${ORDERS_GROUP} else actor_name end as name, max(actor_type) as type, count(*)::int as n
    from naga_log.change_log
    where shop = ${shop} and occurred_at > now() - interval '7 days' and actor_type <> 'pending' ${visible}
    group by 1 order by n desc limit 6`;

  const byCategory = await sql`
    select category, count(*)::int as n from naga_log.change_log
    where shop = ${shop} and occurred_at > now() - interval '7 days' ${visible}
    group by category order by n desc`;

  return {
    totals: totals as { today: number; week: number; price_week: number; stock_week: number; stock_net_week: number; status_week: number; total: number },
    daily: daily as unknown as Array<{ label: string; n: number }>,
    topActors: topActors as unknown as Array<{ name: string; type: string; n: number }>,
    byCategory: byCategory as unknown as Array<{ category: string; n: number }>,
  };
}

/** Import progress for Home and Settings. */
export async function importState(shop: string) {
  const [s] = await db()`
    select s.*, (select count(*)::int from naga_log.variant_snapshots v where v.shop = s.shop) as variants_recorded
    from naga_log.shops s where shop = ${shop}`;
  if (!s) return null;
  const start = new Date(s.installed_at).getTime() - HISTORY_DAYS * 86400_000;
  const end = new Date(s.installed_at).getTime();
  const at = s.backfill_cursor ? new Date(s.backfill_cursor).getTime() : start;
  const historyPct = s.backfill_done ? 100 : Math.max(0, Math.min(99, Math.round(((at - start) / (end - start)) * 100)));
  const started = Boolean(s.last_sync_at);
  return {
    started,
    snapshotDone: Boolean(s.snapshot_done),
    variantsRecorded: Number(s.variants_recorded),
    historyDone: Boolean(s.backfill_done),
    historyPct,
    historyCount: Number(s.backfill_count ?? 0),
    lastSyncAt: s.last_sync_at ? new Date(s.last_sync_at).toISOString() : null,
    lastSyncNote: (s.last_sync_note as string | null) ?? null,
    installedAt: new Date(s.installed_at).toISOString(),
    complete: Boolean(s.snapshot_done && s.backfill_done),
    webhooksRefused: (s.webhooks_refused as string[] | null) ?? [],
  };
}
