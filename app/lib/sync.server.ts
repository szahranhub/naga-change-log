import { db } from "../db.server";
import { unauthenticated, WEBHOOK_TOPICS } from "../shopify.server";
import { bodyHash, normMoney, normTags, normText, numericId, stripHtml, type VariantSnap } from "./diff";
import { actorFromEvent, classifyEvent, type ShopifyEvent } from "./events";
import { recordChanges, ensureShop } from "./store.server";
import { fetchCollectionProducts } from "./webhooks.server";
import { getSettings } from "./settings.server";
import { likelyActor, prunePresence } from "./presence.server";
import { fetchShippingProfile, listShippingProfileIds } from "./shipping.server";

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

export type SyncResult = { shop: string; notes: string[]; error: string | null };

/** One sync pass for a shop, stopping before the time budget runs out. */
/** adminOverride: the signed-in staff member's client, used when a sync is started from the app. */
export async function syncShop(shop: string, budgetMs = 45_000, adminOverride?: Admin): Promise<SyncResult> {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const notes: string[] = [];
  let error: string | null = null;
  try {
    await ensureShop(shop);
    // A function stopped mid-query can leave a connection stuck; clear any of ours older than 2 minutes.
    await db()`select pg_terminate_backend(pid) from pg_stat_activity
               where usename = current_user and pid <> pg_backend_pid() and state = 'active' and now() - xact_start > interval '2 minutes'`.catch(() => {});
    const admin: Admin = adminOverride ?? (await unauthenticated.admin(shop)).admin;

    const [state] = await db()`select * from naga_log.shops where shop = ${shop}`;
    if (!state.webhooks_registered_at || Date.now() - new Date(state.webhooks_registered_at).getTime() > 6 * 3600_000) {
      notes.push(await ensureWebhooks(shop, admin));
    }
    // Each step runs on its own, so a problem in one doesn't stop the others.
    const step = async (name: string, fn: () => Promise<string>) => {
      try {
        notes.push(await fn());
      } catch (err) {
        const msg = (err as Error).message ?? String(err);
        console.error(`sync step ${name} failed for ${shop}`, err);
        notes.push(`${name} failed: ${msg.split("\n")[0].slice(0, 160)}`);
        error ??= `${name}: ${msg.split("\n")[0].slice(0, 160)}`;
      }
    };
    if (!state.snapshot_done) await step("catalogue", () => seedSnapshots(shop, admin, () => left() > 20_000));
    if (state.snapshot_done && state.collections_cursor !== "done") {
      await step("collections", () => seedCollections(shop, admin, () => left() > 22_000));
    }
    await step("shipping", () => seedShipping(shop, admin));
    await step("activity", () => syncLiveEvents(shop, admin, () => left() > 20_000));
    await step("attribution", () => resolvePending(shop));
    if (!state.backfill_done && left() > 15_000) await step("history", () => backfill(shop, admin, () => left() > 12_000));
    await step("cleanup", async () => { await prune(shop); return ""; });
  } catch (err) {
    error = (err as Error).message ?? String(err);
    console.error(`sync for ${shop} stopped early`, err);
    notes.push(`stopped early: ${error}`);
  }
  const note = notes.filter(Boolean).join("; ");
  await db()`update naga_log.shops set last_sync_at = now(), last_sync_note = ${note} where shop = ${shop}`;
  return { shop, notes, error };
}

// ---------- change notifications ----------

/** Topics whose notifications should include SEO fields (namespace "global") and custom metafields. */
const WITH_METAFIELDS = new Set(["PRODUCTS_CREATE", "PRODUCTS_UPDATE", "COLLECTIONS_CREATE", "COLLECTIONS_UPDATE"]);
const NAMESPACES = ["global", "custom"];

/** Subscribe to each change notification separately, and report any Shopify refuses instead of stopping. */
async function ensureWebhooks(shop: string, admin: Admin): Promise<string> {
  const uri = `${(process.env.SHOPIFY_APP_URL ?? "").replace(/\/$/, "")}/webhooks`;
  const existing = await gql<{ webhookSubscriptions: { nodes: Array<{ id: string; topic: string; uri: string | null; metafieldNamespaces: string[] }> } }>(
    admin, `{ webhookSubscriptions(first: 100) { nodes { id topic uri metafieldNamespaces } } }`);
  const mine = new Map(existing.webhookSubscriptions.nodes.filter((n) => n.uri === uri).map((n) => [n.topic, n]));
  const refused: string[] = [];
  for (const topic of WEBHOOK_TOPICS) {
    const want = WITH_METAFIELDS.has(topic) ? NAMESPACES : [];
    const sub = mine.get(topic);
    try {
      if (sub) {
        if (want.length && want.some((ns) => !sub.metafieldNamespaces.includes(ns))) {
          await gql(admin, `mutation($id: ID!, $ns: [String!]) {
            webhookSubscriptionUpdate(id: $id, webhookSubscription: { metafieldNamespaces: $ns }) { userErrors { message } } }`,
            { id: sub.id, ns: want });
        }
        continue;
      }
      const res = await gql<{ webhookSubscriptionCreate: { userErrors: Array<{ message: string }> } }>(admin, `
        mutation($topic: WebhookSubscriptionTopic!, $uri: String!, $ns: [String!]) {
          webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, metafieldNamespaces: $ns }) { userErrors { message } } }`,
        { topic, uri, ns: want.length ? want : null });
      if (res.webhookSubscriptionCreate.userErrors.length) refused.push(topic);
    } catch {
      refused.push(topic);
    }
  }
  await db()`update naga_log.shops set webhooks_registered_at = now(), webhooks_refused = ${refused} where shop = ${shop}`;
  return refused.length ? `Shopify refused notifications: ${refused.join(", ")}` : "change notifications active";
}

/** Record each shipping profile's current rates once, so later edits can be compared (nothing is logged for this). */
async function seedShipping(shop: string, admin: Admin): Promise<string> {
  const ids = await listShippingProfileIds(admin);
  if (!ids.length) return "";
  const have = await db()`select object_id from naga_log.object_snapshots where shop = ${shop} and kind = 'shipping' and object_id = any(${ids})`;
  const done = new Set(have.map((r) => Number(r.object_id)));
  let n = 0;
  for (const id of ids) {
    if (done.has(id)) continue;
    const snap = await fetchShippingProfile(admin, id);
    if (!snap) continue;
    const data = { ...snap.data, complete: snap.complete ? "1" : "0" };
    await db()`insert into naga_log.object_snapshots (shop, kind, object_id, data) values (${shop}, 'shipping', ${id}, ${db().json(data as never)})
               on conflict (shop, kind, object_id) do nothing`;
    n++;
  }
  return n ? `${n} shipping profile${n === 1 ? "" : "s"} recorded` : "";
}

/** Record each collection's current product list, so later additions, removals and reordering can be logged. */
async function seedCollections(shop: string, admin: Admin, more: () => boolean): Promise<string> {
  const list = await gql<{ collections: { nodes: Array<{ id: string }> } }>(admin, `{ collections(first: 250) { nodes { id } } }`);
  const ids = list.collections.nodes.map((n) => numericId(n.id)!);
  const have = await db()`
    select object_id from naga_log.object_snapshots
    where shop = ${shop} and kind = 'collection' and data ? 'products' and object_id = any(${ids})`;
  const done = new Set(have.map((r) => Number(r.object_id)));
  let recorded = 0;
  for (const id of ids) {
    if (done.has(id)) continue;
    if (!more()) break;
    const products = await fetchCollectionProducts(admin, id);
    if (!products) continue;
    // "seeded": the other collection fields come from a different API, so the first notification only sets them.
    await db()`
      insert into naga_log.object_snapshots (shop, kind, object_id, data)
      values (${shop}, 'collection', ${id}, ${db().json({ products, seeded: true } as never)})
      on conflict (shop, kind, object_id) do update set data = naga_log.object_snapshots.data || jsonb_build_object('products', ${db().json(products as never)}::jsonb)`;
    recorded++;
  }
  const remaining = ids.length - done.size - recorded;
  if (remaining <= 0) await db()`update naga_log.shops set collections_cursor = 'done' where shop = ${shop}`;
  return remaining > 0 ? `collections: ${recorded} recorded, ${remaining} to go` : "collection contents recorded";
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
    {
      const variantRows: VariantSnap[] = [];
      const levelRows: Array<{ shop: string; inventory_item_id: number | null; location_id: number | null; available: number | null }> = [];
      for (const n of data.productVariants.nodes) {
        const v: VariantSnap = {
          variant_id: numericId(n.id)!, product_id: numericId(n.product.id)!, product_title: n.product.title,
          variant_title: n.title === "Default Title" ? null : n.title, sku: normText(n.sku),
          price: normMoney(n.price), compare_at_price: normMoney(n.compareAtPrice, true),
          cost: normMoney(n.inventoryItem?.unitCost?.amount), inventory_item_id: numericId(n.inventoryItem?.id),
        };
        variantRows.push(v);
        for (const lvl of n.inventoryItem?.inventoryLevels.nodes ?? []) {
          const qty = lvl.quantities.find((x) => x.name === "available")?.quantity ?? null;
          levelRows.push({ shop, inventory_item_id: v.inventory_item_id, location_id: numericId(lvl.location.id), available: qty });
        }
      }
      const sql = db();
      if (variantRows.length) {
        await sql`insert into naga_log.variant_snapshots ${sql(variantRows.map((v) => ({ shop, ...v })) as never)} on conflict (shop, variant_id) do nothing`;
      }
      if (levelRows.length) {
        await sql`insert into naga_log.inventory_snapshots ${sql(levelRows as never)} on conflict do nothing`;
      }
    }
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
    if (data.products.nodes.length) {
      const sql = db();
      const rows = data.products.nodes.map((n) => ({
        shop, product_id: numericId(n.id)!, title: n.title, handle: normText(n.handle), vendor: normText(n.vendor),
        product_type: normText(n.productType), tags: normTags(n.tags), body_hash: bodyHash(n.descriptionHtml),
        image_count: n.mediaCount?.count ?? null, seeded: true,
      }));
      await sql`insert into naga_log.product_snapshots ${sql(rows as never)} on conflict (shop, product_id) do nothing`;
      // Fill each product's variant list from the variants recorded in the first step.
      await sql`
        update naga_log.product_snapshots p set variant_ids = coalesce(
          (select array_agg(v.variant_id) from naga_log.variant_snapshots v where v.shop = p.shop and v.product_id = p.product_id), '{}')
        where p.shop = ${shop} and p.seeded and p.product_id = any(${rows.map((r) => r.product_id)})`;
    }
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

/** One multi-row insert per page instead of a round trip per record. */
async function insertEventChanges(
  shop: string,
  items: Array<{ c: NonNullable<ReturnType<typeof classifyEvent>>; created: Date; id: number }>,
  origin: "event" | "backfill",
): Promise<number> {
  if (!items.length) return 0;
  const { categories } = await getSettings(shop);
  // Shopify says "a staff member" for these: name whoever had the product open, if anyone.
  for (const it of items) {
    const subject = it.c.category === "collection" ? it.c.resourceId : it.c.productId;
    if (it.c.actor.type === "staff_admin" && subject && origin === "event") {
      const likely = await likelyActor(db(), shop, subject, it.created);
      if (likely) it.c = { ...it.c, actor: { type: likely.type, name: likely.name } };
    }
  }
  const rows = items
    .filter(({ c }) => categories.includes(c.category))
    .map(({ c, created, id }) => ({
      shop, occurred_at: created, category: c.category, action: c.action, resource_type: c.resourceType,
      resource_id: c.resourceId, product_id: c.productId ?? null, resource_title: c.resourceTitle ?? null,
      variant_title: c.variantTitle ?? null, sku: c.sku ?? null, field: c.field ?? null,
      old_value: c.oldValue ?? null, new_value: c.newValue ?? null, delta: c.delta ?? null, location: c.location ?? null,
      actor_type: c.actor.type, actor_name: c.actor.name, actor_email: null, origin, event_id: id,
      details: c.details ? JSON.stringify(c.details) : null,
    }));
  if (!rows.length) return 0;
  const sql = db();
  const inserted = await sql`
    insert into naga_log.change_log ${sql(rows as never)}
    on conflict (shop, event_id) where event_id is not null do nothing
    returning id`;
  return inserted.length;
}

async function syncLiveEvents(shop: string, admin: Admin, more: () => boolean): Promise<string> {
  const sql = db();
  const [state] = await sql`select live_cursor from naga_log.shops where shop = ${shop}`;
  const since: Date = state.live_cursor ?? new Date(Date.now() - 10 * 60_000);
  const q = `created_at:>='${since.toISOString()}' AND ${NOISE_FILTER}`;
  let after: string | null = null;
  let seen = 0;
  let logged = 0;
  let cursor = since;
  do {
    const page = await fetchEvents(admin, q, after);
    const nodes = page.events.nodes;
    seen += nodes.length;
    if (nodes.length) {
      const events = nodes.map((e) => ({
        shop, event_id: numericId(e.id)!, created_at: new Date(e.createdAt), action: e.action,
        subject_type: e.subjectType ?? null, subject_id: numericId(e.subjectId), app_title: e.appTitle,
        attribute_to_user: e.attributeToUser, attribute_to_app: e.attributeToApp, message: stripHtml(e.message).slice(0, 500),
      }));
      await sql`insert into naga_log.shopify_events ${sql(events as never)} on conflict do nothing`;
      const items = nodes
        .map((e) => ({ c: classifyEvent(e, "live"), created: new Date(e.createdAt), id: numericId(e.id)! }))
        .filter((x): x is { c: NonNullable<typeof x.c>; created: Date; id: number } => x.c !== null);
      logged += await insertEventChanges(shop, items, "event");
      for (const e of nodes) {
        const created = new Date(e.createdAt);
        if (created > cursor) cursor = created;
      }
    }
    after = page.events.pageInfo.hasNextPage ? page.events.pageInfo.endCursor : null;
    await sql`update naga_log.shops set live_cursor = ${cursor} where shop = ${shop}`;
  } while (after && more());
  // Nothing new: still mark the window as checked (a little behind now, for records Shopify writes late).
  if (!after) {
    const checked = new Date(Math.max(cursor.getTime(), Date.now() - 2 * 60_000));
    await sql`update naga_log.shops set live_cursor = ${checked} where shop = ${shop}`;
  }
  return `activity: ${seen} records checked, ${logged} logged`;
}

async function backfill(shop: string, admin: Admin, more: () => boolean): Promise<string> {
  const sql = db();
  const [state] = await sql`select backfill_cursor, installed_at from naga_log.shops where shop = ${shop}`;
  let cursor: Date = state.backfill_cursor;
  const until: Date = state.installed_at;
  const q = `created_at:>='${cursor.toISOString()}' AND created_at:<'${until.toISOString()}' AND ${NOISE_FILTER}`;
  let after: string | null = null;
  let done = false;
  while (more()) {
    const page = await fetchEvents(admin, q, after);
    const items = page.events.nodes
      .map((e) => ({ c: classifyEvent(e, "backfill"), created: new Date(e.createdAt), id: numericId(e.id)! }))
      .filter((x): x is { c: NonNullable<typeof x.c>; created: Date; id: number } => x.c !== null);
    const logged = await insertEventChanges(shop, items, "backfill");
    for (const e of page.events.nodes) {
      const created = new Date(e.createdAt);
      if (created > cursor) cursor = created;
    }
    await sql`update naga_log.shops set backfill_cursor = ${cursor}, backfill_count = backfill_count + ${logged} where shop = ${shop}`;
    if (!page.events.pageInfo.hasNextPage) { done = true; break; }
    after = page.events.pageInfo.endCursor;
  }
  if (done) await sql`update naga_log.shops set backfill_done = true where shop = ${shop}`;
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
      const kinds = Number(r.delta) < 0 ? ["order"] : ["refund", "cancel"];
      const [o] = await db()`
        select order_name, kind from naga_log.recent_order_items
        where shop = ${shop} and kind = any(${kinds}) and variant_id = ${r.resource_id}
          and created_at between ${r.occurred_at}::timestamptz - interval '5 minutes' and ${r.occurred_at}::timestamptz + interval '2 minutes'
        order by abs(extract(epoch from created_at - ${r.occurred_at}::timestamptz)) limit 1`;
      if (o) actor = { type: "order", name: o.kind === "order" ? `Order ${o.order_name}` : o.kind === "cancel" ? `Cancelled order ${o.order_name}` : `Refund on ${o.order_name}` };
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

    // A staff member (or nothing) reported: name whoever had the product open, if anyone.
    if (!actor || actor.type === "staff_admin") {
      const likely = await likelyActor(db(), shop, r.category === "collection" ? r.resource_id : r.product_id, new Date(r.occurred_at));
      if (likely) actor = { type: likely.type, name: likely.name };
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
  await prunePresence(shop);
  const { retentionMonths } = await getSettings(shop);
  if (retentionMonths > 0) {
    await db()`delete from naga_log.change_log where shop = ${shop} and occurred_at < now() - make_interval(months => ${retentionMonths})`;
  }
  await db()`delete from naga_log.recent_order_items where shop = ${shop} and created_at < now() - interval '3 days'`;
  await db()`delete from naga_log.shopify_events where shop = ${shop} and created_at < now() - interval '3 days'`;
  await db()`delete from naga_log.pending_edits where shop = ${shop} and created_at < now() - interval '2 days'`;
}
