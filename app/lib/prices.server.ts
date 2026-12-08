import { db } from "../db.server";

export type PricePoint = { t: number; price: number | null; compare: number | null };
export type SaleMarker = { t: number; kind: "start" | "end" };
export type PriceGroup = { label: string; variantCount: number; points: PricePoint[]; markers: SaleMarker[] };
export type PriceChange = {
  id: number; t: number; variant: string | null; field: string; before: string | null; after: string | null; who: string; whoType: string;
};

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const onSale = (p: { price: number | null; compare: number | null }) => p.compare !== null && p.price !== null && p.compare > p.price;

/**
 * Price and compare-at price over time for each variant of a product, rebuilt from the log and the current values.
 * Variants with exactly the same history are shown as one line.
 */
export async function priceHistory(shop: string, productId: number) {
  const sql = db();
  const [variants, changes, [shopRow], [product]] = await Promise.all([
    sql`select variant_id, variant_title, sku, price, compare_at_price from naga_log.variant_snapshots
        where shop = ${shop} and product_id = ${productId} order by variant_id`,
    sql`select id, occurred_at, resource_id, variant_title, category, old_value, new_value, actor_name, actor_type
        from naga_log.change_log
        where shop = ${shop} and product_id = ${productId} and category in ('price', 'compare_at_price')
        order by occurred_at, id`,
    sql`select installed_at from naga_log.shops where shop = ${shop}`,
    sql`select title from naga_log.product_snapshots where shop = ${shop} and product_id = ${productId}`,
  ]);
  const start = Math.min(
    shopRow ? new Date(shopRow.installed_at).getTime() : Date.now(),
    changes.length ? new Date(changes[0].occurred_at).getTime() - 3600_000 : Date.now(),
  );
  const now = Date.now();

  // Per variant: walk the changes forwards, starting from the value before the first change (or today's value).
  const perVariant = variants.map((v) => {
    const own = changes.filter((c) => Number(c.resource_id) === Number(v.variant_id));
    const firstPrice = own.find((c) => c.category === "price");
    const firstCompare = own.find((c) => c.category === "compare_at_price");
    let price = firstPrice ? num(firstPrice.old_value) : num(v.price);
    let compare = firstCompare ? num(firstCompare.old_value) : num(v.compare_at_price);
    const points: PricePoint[] = [{ t: start, price, compare }];
    const markers: SaleMarker[] = [];
    for (const c of own) {
      const t = new Date(c.occurred_at).getTime();
      const before = { price, compare };
      if (c.category === "price") price = num(c.new_value);
      else compare = num(c.new_value);
      const after = { price, compare };
      const last = points[points.length - 1];
      if (last.t === t) Object.assign(last, after);
      else points.push({ t, ...after });
      if (!onSale(before) && onSale(after)) markers.push({ t, kind: "start" });
      if (onSale(before) && !onSale(after)) markers.push({ t, kind: "end" });
    }
    points.push({ t: now, price, compare });
    return { title: (v.variant_title as string | null) ?? "Default", points, markers };
  });

  // Group identical histories.
  const groups = new Map<string, { titles: string[]; points: PricePoint[]; markers: SaleMarker[] }>();
  for (const v of perVariant) {
    const key = JSON.stringify(v.points.slice(0, -1).map((p) => [Math.round(p.t / 60_000), p.price, p.compare]));
    const g = groups.get(key);
    if (g) g.titles.push(v.title);
    else groups.set(key, { titles: [v.title], points: v.points, markers: v.markers });
  }
  const list: PriceGroup[] = [...groups.values()]
    .map((g) => ({
      label: groups.size === 1 ? "All variants" : g.titles.length > 3 ? `${g.titles.slice(0, 3).join(", ")} +${g.titles.length - 3} more` : g.titles.join(", "),
      variantCount: g.titles.length,
      points: g.points,
      markers: g.markers,
    }))
    .sort((a, b) => b.variantCount - a.variantCount);

  const log: PriceChange[] = changes.map((c) => ({
    id: Number(c.id), t: new Date(c.occurred_at).getTime(), variant: c.variant_title,
    field: c.category === "price" ? "Price" : "Compare-at price", before: c.old_value, after: c.new_value,
    who: c.actor_name, whoType: c.actor_type,
  })).reverse();

  return { title: (product?.title as string | undefined) ?? (variants[0] ? "Product" : null), start, groups: list, changes: log };
}

/** Products with price changes in the last N days, most recent first. */
export async function recentlyRepriced(shop: string, days: number) {
  const rows = await db()`
    select c.product_id, max(c.resource_title) as title, count(*)::int as changes, max(c.occurred_at) as last_at,
           (select min(price) from naga_log.variant_snapshots v where v.shop = ${shop} and v.product_id = c.product_id) as min_price,
           (select max(price) from naga_log.variant_snapshots v where v.shop = ${shop} and v.product_id = c.product_id) as max_price
    from naga_log.change_log c
    where c.shop = ${shop} and c.category in ('price', 'compare_at_price') and c.product_id is not null
      and c.occurred_at > now() - make_interval(days => ${days})
    group by c.product_id order by last_at desc limit 100`;
  return rows as unknown as Array<{ product_id: number; title: string; changes: number; last_at: Date; min_price: string | null; max_price: string | null }>;
}

/** Search the recorded catalogue by product name or SKU. */
export async function searchProducts(shop: string, q: string) {
  const like = `%${q.toLowerCase().replace(/[%_\\]/g, (m) => "\\" + m)}%`;
  const rows = await db()`
    select v.product_id, max(v.product_title) as title, min(v.price) as min_price, max(v.price) as max_price,
           bool_or(v.compare_at_price > v.price) as on_sale
    from naga_log.variant_snapshots v
    where v.shop = ${shop} and (lower(v.product_title) like ${like} or lower(coalesce(v.sku, '')) like ${like})
    group by v.product_id order by max(v.product_title) limit 50`;
  return rows as unknown as Array<{ product_id: number; title: string; min_price: string | null; max_price: string | null; on_sale: boolean }>;
}
