import { db } from "../db.server";
import { unauthenticated, registerWebhooks } from "../shopify.server";
import { bodyHash, normMoney, normTags, normText, numericId, stripHtml, type VariantSnap } from "./diff";
import { actorFromEvent, classifyEvent, type ShopifyEvent } from "./events";
import { recordChanges, ensureShop } from "./store.server";
import { upsertVariant } from "./webhooks.server";
import { getSettings } from "./settings.server";

type Admin = Awaited<ReturnType<typeof unauthenticated.admin>>["admin"];

async function gql<T>(admin: Admin, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await admin.graphql(query, { variables });
  const json = (await res.json()) as { data?: T; errors?: unknown };
  if (!json.data) throw new Error(`Shopify query failed: ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
  return json.data;
}

const EVENT_FIELDS = `
  id action message createdAt appTitle attributeToApp attributeToUser
  ... on BasicEvent { subjectType subjectId arguments }`;

const NOISE_FILTER =
  "-action:mail_sent AND -action:sale_success AND -action:sale_pending AND -action:placed AND -action:order_placed " +
  "AND -action:confirmed AND -action:confirmation_number_generated AND -action:chargeback_risk_assessed " +
  "AND -subject_type:CUSTOMER AND comments:false";

export type SyncResult = { shop: string; notes: string[] };

/** One sync pass for a shop, stopping before the time budget runs out. */
export async function syncShop(shop: string, budgetMs = 45_000): Promise<SyncResult> {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const notes: string[] = [];
  await ensureShop(shop);
  const { admin, session } = await unauthenticated.admin(shop);

  const [state] = await db()`select * from naga_log.shops where shop = ${shop}`;
  if (!state.webhooks_registered_at) {
    await registerWebhooks({ session });
    await db()`update naga_log.shops set webhooks_registered_at = now() where shop = ${shop}`;
    notes.push("change notifications registered");
  }

  try {
    if (!state.snapshot_done) notes.push(await seedSnapshots(shop, admin, () => left() > 20_000));
    notes.push(await syncLiveEvents(shop, admin, () => left() > 15_000));
    notes.push(await resolvePending(shop));
    if (!state.backfill_done && left() > 15_000) notes.push(await backfill(shop, admin, () => left() > 8_000));
    await prune(shop);
  } catch (err) {
    notes.push(`stopped early: ${(err as Error).message}`);
  }
  const note = notes.filter(Boolean).join("; ");
  await db()`update naga_log.shops set last_sync_at = now(), last_sync_note = ${note} where shop = ${shop}`;
  return { shop, notes };
}

// ---------- first import of current prices, stock and product details ----------

async function seedSnapshots(shop: string, admin: Admin, more: () => boolean): Promise<string> {
  const locs = await gql<{ locations: { nodes: Array<{ id: string; name: string }> } }>(
    admin, `{ locations(first: 50, includeInactive: true) { nodes { id name } } }`);
  for (const l of locs.locations.nodes) {
    await db()`
      insert into naga_log.locations (shop, location_id, name) values (${shop}, ${numericId(l.id)}, ${l.name})
      on conflict (shop, location_id) do update set name = excluded.name`;
  }

  let [state] = await db()`select variants_cursor, products_cursor from naga_log.shops where shop = ${shop}`;
  let variants = 0;
  let products = 0;

  // Variants: price, compare-at price, cost, SKU and stock per location
  while (more() && state.variants_cursor !== "done") {
    type VPage = {
      productVariants: {
        nodes: Array<{
          id: string; title: string; sku: string | null; price: string; compareAtPrice: string | null;
          product: { id: string; title: string };
          inventoryItem: {
            id: string; unitCost: { amount: string } | null;
            inventoryLevels: { nodes: Array<{ location: { id: string }; quantities: Array<{ name: string; quantity: number }> }> };
          } | null;
        }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    };
    const data = await gql<VPage>(admin, `query($after: String) {
      productVariants(first: 100, after: $after) {
        nodes { id title sku price compareAtPrice product { id title }
          inventoryItem { id unitCost { amount }
            inventoryLevels(first: 5) { nodes { location { id } quantities(names: ["available"]) { name quantity } } } } }
        pageInfo { hasNextPage endCursor } } }`, { after: state.variants_cursor });
    await db().begin(async (q) => {
      for (const n of data.productVariants.nodes) {
        const v: VariantSnap = {
          variant_id: numericId(n.id)!, product_id: numericId(n.product.id)!, product_title: n.product.title,
          variant_title: n.title === "Default Title" ? null : n.title, sku: normText(n.sku),
          price: normMoney(n.price), compare_at_price: normMoney(n.compareAtPrice, true),
          cost: normMoney(n.inventoryItem?.unitCost?.amount), inventory_item_id: numericId(n.inventoryItem?.id),
        };
        await upsertVariant(q, shop, v, true);
        for (const lvl of n.inventoryItem?.inventoryLevels.nodes ?? []) {
          const qty = lvl.quantities.find((x) => x.name === "available")?.quantity ?? null;
          await q`
            insert into naga_log.inventory_snapshots (shop, inventory_item_id, location_id, available)
            values (${shop}, ${v.inventory_item_id}, ${numericId(lvl.location.id)}, ${qty})
            on conflict do nothing`;
        }
      }
    });
    variants += data.productVariants.nodes.length;
    const cursor = data.productVariants.pageInfo.hasNextPage ? data.productVariants.pageInfo.endCursor : "done";
    await db()`update naga_log.shops set variants_cursor = ${cursor} where shop = ${shop}`;
    state = { ...state, variants_cursor: cursor };
  }

  // Products: title, handle, vendor, type, tags, description, media
  while (more() && state.variants_cursor === "done" && state.products_cursor !== "done") {
    type PPage = {
      products: {
        nodes: Array<{
          id: string; title: string; handle: string; vendor: string; productType: string; tags: string[];
          descriptionHtml: string; mediaCount: { count: number } | null;
        }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    };
    const data = await gql<PPage>(admin, `query($after: String) {
      products(first: 100, after: $after) {
        nodes { id title handle vendor productType tags descriptionHtml mediaCount { count } }
        pageInfo { hasNextPage endCursor } } }`, { after: state.products_cursor });
    await db().begin(async (q) => {
      for (const n of data.products.nodes) {
        const id = numericId(n.id)!;
        await q`
          insert into naga_log.product_snapshots
            (shop, product_id, title, handle, vendor, product_type, tags, body_hash, image_count, variant_ids, seeded)
          values (${shop}, ${id}, ${n.title}, ${normText(n.handle)}, ${normText(n.vendor)}, ${normText(n.productType)},
                  ${normTags(n.tags)}, ${bodyHash(n.descriptionHtml)}, ${n.mediaCount?.count ?? null},
                  coalesce((select array_agg(variant_id) from naga_log.variant_snapshots where shop = ${shop} and product_id = ${id}), '{}'),
                  true)
          on conflict (shop, product_id) do nothing`;
      }
    });
    products += data.products.nodes.length;
    const cursor = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : "done";
    await db()`update naga_log.shops set products_cursor = ${cursor} where shop = ${shop}`;
    state = { ...state, products_cursor: cursor };
  }

  if (state.variants_cursor === "done" && state.products_cursor === "done") {
    await db()`update naga_log.shops set snapshot_done = true where shop = ${shop}`;
    return `current catalogue recorded (${variants} variants, ${products} products this pass)`;
  }
  return `recording current catalogue (${variants} variants, ${products} products this pass)`;
}

// ---------- Shopify activity records ----------

type EventsPage = { events: { nodes: ShopifyEvent[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };

async function fetchEvents(admin: Admin, query: string, after: string | null) {
  return gql<EventsPage>(admin, `query($q: String!, $after: String) {
    events(first: 250, after: $after, sortKey: CREATED_AT, query: $q) {
      nodes { ${EVENT_FIELDS} } pageInfo { hasNextPage endCursor } } }`, { q: query, after });
}

async function syncLiveEvents(shop: string, admin: Admin, more: () => boolean): Promise<string> {
  const [state] = await db()`select live_cursor from naga_log.shops where shop = ${shop}`;
  const since: Date = state.live_cursor ?? new Date(Date.now() - 10 * 60_000);
  const q = `created_at:>='${since.toISOString()}' AND ${NOISE_FILTER}`;
  let after: string | null = null;
  let seen = 0;
  let logged = 0;
  let cursor = since;
  do {
    const page = await fetchEvents(admin, q, after);
    for (const e of page.events.nodes) {
      seen++;
      const id = numericId(e.id)!;
      const created = new Date(e.createdAt);
      await db()`
        insert into naga_log.shopify_events
          (shop, event_id, created_at, action, subject_type, subject_id, app_title, attribute_to_user, attribute_to_app, message)
        values (${shop}, ${id}, ${created}, ${e.action}, ${e.subjectType ?? null}, ${numericId(e.subjectId)},
                ${e.appTitle}, ${e.attributeToUser}, ${e.attributeToApp}, ${stripHtml(e.message).slice(0, 500)})
        on conflict do nothing`;
      const c = classifyEvent(e, "live");
      if (c) logged += await db().begin((tx) => recordChanges(tx, shop, [c], { occurredAt: created, origin: "event", actor: c.actor, eventId: id }));
      if (created > cursor) cursor = created;
    }
    after = page.events.pageInfo.hasNextPage ? page.events.pageInfo.endCursor : null;
    await db()`update naga_log.shops set live_cursor = ${cursor} where shop = ${shop}`;
  } while (after && more());
  // Nothing new: still mark the window as checked (a little behind now, for records Shopify writes late).
  if (!after) {
    const checked = new Date(Math.max(cursor.getTime(), Date.now() - 2 * 60_000));
    await db()`update naga_log.shops set live_cursor = ${checked} where shop = ${shop}`;
  }
  return `activity: ${seen} records checked, ${logged} logged`;
}

async function backfill(shop: string, admin: Admin, more: () => boolean): Promise<string> {
  const [state] = await db()`select backfill_cursor, installed_at from naga_log.shops where shop = ${shop}`;
  let cursor: Date = state.backfill_cursor;
  const until: Date = state.installed_at;
  const q = `created_at:>='${cursor.toISOString()}' AND created_at:<'${until.toISOString()}' AND ${NOISE_FILTER}`;
  let after: string | null = null;
  let logged = 0;
  let done = false;
  while (more()) {
    const page = await fetchEvents(admin, q, after);
    for (const e of page.events.nodes) {
      const c = classifyEvent(e, "backfill");
      const created = new Date(e.createdAt);
      if (c) logged += await db().begin((tx) => recordChanges(tx, shop, [c], { occurredAt: created, origin: "backfill", actor: c.actor, eventId: numericId(e.id) }));
      if (created > cursor) cursor = created;
    }
    await db()`update naga_log.shops set backfill_cursor = ${cursor}, backfill_count = backfill_count + ${logged} where shop = ${shop}`;
    logged = 0;
    if (!page.events.pageInfo.hasNextPage) { done = true; break; }
    after = page.events.pageInfo.endCursor;
  }
  if (done) await db()`update naga_log.shops set backfill_done = true where shop = ${shop}`;
  return done ? "history import finished" : `history imported up to ${cursor.toISOString().slice(0, 10)}`;
}

// ---------- working out who made webhook-reported changes ----------

async function resolvePending(shop: string): Promise<string> {
  const [state] = await db()`select live_cursor from naga_log.shops where shop = ${shop}`;
  // Only decide once activity records have been read past the change (with a two-minute margin).
  const rows = await db()`
    select id, occurred_at, category, resource_type, resource_id, product_id, delta
    from naga_log.change_log
    where shop = ${shop} and actor_type = 'pending' and occurred_at < ${state.live_cursor}::timestamptz - interval '2 minutes'
    order by occurred_at limit 500`;
  let resolved = 0;
  for (const r of rows) {
    let actor: { type: string; name: string } | null = null;

    if (r.category === "inventory" && r.resource_id && r.delta !== null) {
      const kind = Number(r.delta) < 0 ? "order" : "refund";
      const [o] = await db()`
        select order_name from naga_log.recent_order_items
        where shop = ${shop} and kind = ${kind} and variant_id = ${r.resource_id}
          and created_at between ${r.occurred_at}::timestamptz - interval '5 minutes' and ${r.occurred_at}::timestamptz + interval '2 minutes'
        order by abs(extract(epoch from created_at - ${r.occurred_at}::timestamptz)) limit 1`;
      if (o) actor = { type: "order", name: kind === "order" ? `Order ${o.order_name}` : `Refund on ${o.order_name}` };
    }

    if (!actor) {
      const subjects = [r.product_id, r.resource_id].filter((x) => x !== null && x !== undefined);
      if (subjects.length) {
        const [e] = await db()`
          select app_title, attribute_to_app, attribute_to_user, subject_type from naga_log.shopify_events
          where shop = ${shop} and subject_id = any(${subjects})
            and created_at between ${r.occurred_at}::timestamptz - interval '2 minutes' and ${r.occurred_at}::timestamptz + interval '2 minutes'
            and (attribute_to_user or attribute_to_app)
          order by abs(extract(epoch from created_at - ${r.occurred_at}::timestamptz)) limit 1`;
        if (e) {
          actor = actorFromEvent({ appTitle: e.app_title, attributeToApp: e.attribute_to_app, attributeToUser: e.attribute_to_user, subjectType: e.subject_type });
        }
      }
    }

    if (!actor && Date.now() - new Date(r.occurred_at).getTime() > 15 * 60_000) {
      actor = { type: "unknown", name: "Staff or app (not reported by Shopify)" };
    }
    if (actor) {
      await db()`update naga_log.change_log set actor_type = ${actor.type}, actor_name = ${actor.name} where id = ${r.id}`;
      resolved++;
    }
  }
  return rows.length ? `${resolved} of ${rows.length} changes attributed` : "";
}

async function prune(shop: string) {
  const { retentionMonths } = await getSettings(shop);
  if (retentionMonths > 0) {
    await db()`delete from naga_log.change_log where shop = ${shop} and occurred_at < now() - make_interval(months => ${retentionMonths})`;
  }
  await db()`delete from naga_log.recent_order_items where shop = ${shop} and created_at < now() - interval '3 days'`;
  await db()`delete from naga_log.shopify_events where shop = ${shop} and created_at < now() - interval '3 days'`;
  await db()`delete from naga_log.pending_edits where shop = ${shop} and created_at < now() - interval '2 days'`;
}
