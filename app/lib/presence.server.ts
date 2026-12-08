import { db } from "../db.server";
import type { Actor } from "./events";
import type { Q } from "./store.server";

/** A visit counts as continuing if the next ping comes within this gap. */
const VISIT_GAP = "5 minutes";

export type Viewer = { userId: number; name: string; email: string | null; role: "owner" | "collaborator" | "staff" };

/** Called by the product-page card when it loads and every minute while it stays open. */
export async function recordPresence(shop: string, productId: number, v: Viewer) {
  const sql = db();
  const [open] = await sql`
    update naga_log.presence set last_seen = now(), user_name = ${v.name}, user_email = ${v.email}, user_role = ${v.role}
    where id = (select id from naga_log.presence
                where shop = ${shop} and user_id = ${v.userId} and product_id = ${productId}
                  and last_seen > now() - ${VISIT_GAP}::interval
                order by last_seen desc limit 1)
    returning id`;
  if (!open) {
    await sql`
      insert into naga_log.presence (shop, product_id, user_id, user_name, user_email, user_role)
      values (${shop}, ${productId}, ${v.userId}, ${v.name}, ${v.email}, ${v.role})`;
  }
}

/** Others who have the product open right now (pinged in the last 2 minutes). */
export async function currentViewers(shop: string, productId: number) {
  const rows = await db()`
    select distinct on (user_id) user_id, user_name, user_role from naga_log.presence
    where shop = ${shop} and product_id = ${productId} and last_seen > now() - interval '2 minutes'
    order by user_id, last_seen desc`;
  return rows.map((r) => ({ userId: Number(r.user_id), name: r.user_name as string, role: r.user_role as string }));
}

/**
 * Who had this product open when a change happened: the page was opened before the change (or within 30 seconds
 * after, for slow notifications) and was still open up to 2 minutes before it.
 */
export async function likelyActor(q: Q | ReturnType<typeof db>, shop: string, productId: number | null | undefined, at: Date): Promise<(Actor & { email: string | null }) | null> {
  if (!productId) return null;
  const rows = await (q as ReturnType<typeof db>)`
    select user_name, max(user_email) as user_email, max(user_role) as user_role
    from naga_log.presence
    where shop = ${shop} and product_id = ${productId}
      and first_seen <= ${at}::timestamptz + interval '30 seconds'
      and last_seen >= ${at}::timestamptz - interval '2 minutes'
    group by user_name order by max(last_seen) desc limit 3`;
  if (!rows.length) return null;
  const role = (r: { user_role: string }) => (r.user_role === "collaborator" ? " (collaborator)" : r.user_role === "owner" ? " (owner)" : "");
  const names = rows.map((r) => `${r.user_name}${role(r as { user_role: string })}`);
  return {
    type: "likely",
    name: `Likely: ${names.join(" or ")}`,
    email: rows.length === 1 ? (rows[0].user_email as string | null) : null,
  };
}

export async function prunePresence(shop: string) {
  await db()`delete from naga_log.presence where shop = ${shop} and last_seen < now() - interval '7 days'`;
}

/**
 * Match this product's changes that are still "Being identified": an order or refund for stock movements,
 * otherwise whoever had the product open. Runs when the product-page card loads.
 */
export async function resolveProductPending(shop: string, productId: number, kind: "product" | "collection" = "product") {
  const sql = db();
  const rows = await sql`
    select id, occurred_at, category, resource_id, delta from naga_log.change_log
    where shop = ${shop} and actor_type = 'pending' and occurred_at < now() - interval '45 seconds'
      and (${kind === "collection" ? sql`category = 'collection' and resource_id = ${productId}` : sql`product_id = ${productId}`})
    order by occurred_at limit 20`;
  for (const r of rows) {
    const at = new Date(r.occurred_at);
    if (r.category === "inventory" && r.resource_id && r.delta !== null) {
      const kinds = Number(r.delta) < 0 ? ["order"] : ["refund", "cancel"];
      const [o] = await sql`
        select order_name, kind from naga_log.recent_order_items
        where shop = ${shop} and kind = any(${kinds}) and variant_id = ${r.resource_id}
          and created_at between ${at}::timestamptz - interval '5 minutes' and ${at}::timestamptz + interval '2 minutes'
        limit 1`;
      if (o) {
        const name = o.kind === "order" ? `Order ${o.order_name}` : o.kind === "cancel" ? `Cancelled order ${o.order_name}` : `Refund on ${o.order_name}`;
        await sql`update naga_log.change_log set actor_type = 'order', actor_name = ${name} where id = ${r.id}`;
        continue;
      }
    }
    const likely = await likelyActor(sql, shop, productId, at);
    if (likely) {
      await sql`update naga_log.change_log set actor_type = ${likely.type}, actor_name = ${likely.name}, actor_email = ${likely.email} where id = ${r.id}`;
    }
  }
}
