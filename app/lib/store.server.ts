import type postgres from "postgres";
import { db } from "../db.server";
import type { Change } from "./diff";
import type { Actor } from "./events";
import { getSettings } from "./settings.server";
import { HISTORY_DAYS } from "./history";
import { likelyActor } from "./presence.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Q = postgres.TransactionSql<{}>;

export const PENDING: Actor = { type: "pending", name: "Being identified…" };

export async function ensureShop(shop: string) {
  await db()`
    insert into naga_log.shops (shop, installed_at, live_cursor, backfill_cursor)
    values (${shop}, now(), now() - interval '10 minutes', now() - make_interval(days => ${HISTORY_DAYS}))
    on conflict (shop) do nothing`;
}

type Ctx = { occurredAt: Date; origin: "webhook" | "event" | "editor" | "backfill"; actor?: Actor; actorEmail?: string | null; eventId?: number | null };

/**
 * Writes log rows. Changes that match an edit made in this app's editor take that staff member's name;
 * the editor itself writes rows for edits no webhook has claimed yet.
 */
export async function recordChanges(q: Q, shop: string, changes: Change[], ctx: Ctx): Promise<number> {
  let written = 0;
  const { categories } = await getSettings(shop);
  for (const c of changes) {
    if (ctx.origin !== "editor" && !categories.includes(c.category)) continue; // turned off in Settings
    let actor = ctx.actor ?? PENDING;
    let actorEmail = ctx.actorEmail ?? null;

    if (c.matchKey && ctx.origin === "webhook") {
      const [intent] = await q`
        select id, status, actor_name, actor_email from naga_log.pending_edits
        where shop = ${shop} and key_type = ${c.matchKey.keyType} and key_id = ${c.matchKey.keyId}
          and field = ${c.matchKey.field}
          and coalesce(location_id, 0) = ${c.matchKey.locationId ?? 0}
          and coalesce(new_value, '') = ${c.newValue ?? ""}
          and status in ('pending', 'done')
          and created_at > now() - interval '15 minutes'
        order by created_at desc limit 1
        for update`;
      if (intent) {
        if (intent.status === "done") continue; // the editor already wrote this row
        await q`update naga_log.pending_edits set status = 'consumed' where id = ${intent.id}`;
        actor = { type: "staff", name: intent.actor_name };
        actorEmail = intent.actor_email;
      }
    }

    // Not attributed yet: if someone had this product open in the admin, name them as the likely person.
    // Stock decreases wait for the order check first (an order is the more likely cause).
    if (actor.type === "pending" && ctx.origin === "webhook" && !(c.category === "inventory" && (c.delta ?? 0) < 0)) {
      const likely = await likelyActor(q, shop, c.category === "collection" ? c.resourceId : c.productId, ctx.occurredAt);
      if (likely) {
        actor = { type: likely.type, name: likely.name };
        actorEmail = likely.email;
      }
    }

    const rows = await q`
      insert into naga_log.change_log
        (shop, occurred_at, category, action, resource_type, resource_id, product_id, resource_title, variant_title, sku,
         field, old_value, new_value, delta, location, actor_type, actor_name, actor_email, origin, event_id, details)
      values
        (${shop}, ${ctx.occurredAt}, ${c.category}, ${c.action}, ${c.resourceType}, ${c.resourceId}, ${c.productId ?? null},
         ${c.resourceTitle ?? null}, ${c.variantTitle ?? null}, ${c.sku ?? null}, ${c.field ?? null},
         ${c.oldValue ?? null}, ${c.newValue ?? null}, ${c.delta ?? null}, ${c.location ?? null},
         ${actor.type}, ${actor.name}, ${actorEmail}, ${ctx.origin}, ${ctx.eventId ?? null},
         ${c.details ? q.json(c.details as never) : null})
      on conflict (shop, event_id) where event_id is not null do nothing
      returning id`;
    written += rows.length;
  }
  return written;
}

export async function locationName(q: Q, shop: string, locationId: number | null): Promise<string | null> {
  if (!locationId) return null;
  const [row] = await q`select name from naga_log.locations where shop = ${shop} and location_id = ${locationId}`;
  return row?.name ?? null;
}

export async function shopState(shop: string) {
  const [row] = await db()`select * from naga_log.shops where shop = ${shop}`;
  return row ?? null;
}
