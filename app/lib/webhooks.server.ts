import { db } from "../db.server";
import {
  bodyHash, diffFields, diffInventory, diffProductUpdate, normMoney, numericId,
  type Change, type ProductPayload, type ProductSnap, type VariantSnap,
} from "./diff";
import { recordChanges, locationName, type Q } from "./store.server";
import type { Actor } from "./events";
import { fetchShippingProfile } from "./shipping.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Payload = any;
type AdminGraphql = { graphql: (query: string, opts?: { variables?: Record<string, unknown> }) => Promise<Response> };

const NOT_REPORTED: Actor = { type: "unknown", name: "Staff or app (not reported by Shopify)" };

export async function handleWebhook(topic: string, shop: string, payload: Payload, admin?: AdminGraphql) {
  await dispatch(topic, shop, payload, admin);
  // Stock moves and the order or refund behind them arrive in either order: pair them up straight away.
  if (/^(ORDERS_|REFUNDS_|INVENTORY_LEVELS_UPDATE)/.test(topic.toUpperCase().replace("/", "_"))) {
    await matchLateIntents(shop).catch((err) => console.error("matchLateIntents failed", err));
    await matchPendingStock(shop).catch((err) => console.error("matchPendingStock failed", err));
  }
}

/** Name the order, cancellation or refund behind stock changes that are still "Being identified". */
export async function matchPendingStock(shop: string) {
  await db()`
    update naga_log.change_log c
    set actor_type = 'order',
        actor_name = case r.kind when 'order' then 'Order ' || r.order_name
                                 when 'cancel' then 'Cancelled order ' || r.order_name
                                 else 'Refund on ' || r.order_name end
    from (select distinct on (c2.id) c2.id as cid, r2.kind, r2.order_name
          from naga_log.change_log c2
          join naga_log.recent_order_items r2
            on r2.shop = c2.shop and r2.variant_id = c2.resource_id
           and r2.kind = any(case when c2.delta < 0 then array['order'] else array['refund','cancel'] end)
           and r2.created_at between c2.occurred_at - interval '5 minutes' and c2.occurred_at + interval '2 minutes'
          where c2.shop = ${shop} and c2.actor_type = 'pending' and c2.category = 'inventory'
            and c2.delta is not null and c2.occurred_at > now() - interval '2 hours'
          order by c2.id, abs(extract(epoch from r2.created_at - c2.occurred_at))) r
    where c.id = r.cid`;
}

/**
 * Another app can tell us who it acted for slightly AFTER the change notification was already logged.
 * Pair such late declarations with the stock or price rows still "Being identified".
 */
export async function matchLateIntents(shop: string) {
  await db()`
    with hit as (
      update naga_log.change_log c
      set actor_type = 'staff', actor_name = i.actor_name, actor_email = i.actor_email
      from naga_log.pending_edits i
      join naga_log.variant_snapshots v on v.shop = i.shop and v.inventory_item_id = i.key_id
      where i.shop = ${shop} and i.status = 'pending' and i.key_type = 'inventory' and i.field = 'available'
        and i.created_at > now() - interval '30 minutes'
        and c.shop = i.shop and c.category = 'inventory' and c.actor_type = 'pending'
        and c.resource_id = v.variant_id and c.new_value = i.new_value
        and c.occurred_at between i.created_at - interval '30 minutes' and i.created_at + interval '1 minute'
      returning i.id)
    update naga_log.pending_edits set status = 'consumed' where id in (select id from hit)`;
  await db()`
    with hit as (
      update naga_log.change_log c
      set actor_type = 'staff', actor_name = i.actor_name, actor_email = i.actor_email
      from naga_log.pending_edits i
      where i.shop = ${shop} and i.status = 'pending' and i.key_type = 'variant'
        and i.created_at > now() - interval '30 minutes'
        and c.shop = i.shop and c.resource_type = 'variant' and c.actor_type = 'pending'
        and c.resource_id = i.key_id and c.new_value = i.new_value
        and c.field = case i.field when 'price' then 'Price' else 'Compare-at price' end
        and c.occurred_at between i.created_at - interval '30 minutes' and i.created_at + interval '1 minute'
      returning i.id)
    update naga_log.pending_edits set status = 'consumed' where id in (select id from hit)`;
}

async function dispatch(topic: string, shop: string, payload: Payload, admin?: AdminGraphql) {
  const t = topic.toUpperCase().replace("/", "_");
  const now = new Date();
  switch (t) {
    case "PRODUCTS_CREATE":
    case "PRODUCTS_UPDATE":
      return productUpdate(shop, payload as ProductPayload & { updated_at?: string });
    case "PRODUCTS_DELETE":
      await db()`delete from naga_log.variant_snapshots where shop = ${shop} and product_id = ${payload.id}`;
      await db()`delete from naga_log.product_snapshots where shop = ${shop} and product_id = ${payload.id}`;
      return; // the deletion itself is logged from Shopify's activity record, which says who did it
    case "INVENTORY_LEVELS_UPDATE":
      return inventoryLevel(shop, payload);
    case "INVENTORY_ITEMS_UPDATE":
      return inventoryItem(shop, payload);
    case "COLLECTIONS_CREATE":
    case "COLLECTIONS_UPDATE":
    case "COLLECTIONS_DELETE":
      return collection(shop, t, payload, admin);
    case "PROFILES_CREATE":
    case "PROFILES_UPDATE":
    case "PROFILES_DELETE":
      return shippingProfile(shop, t, payload, admin);
    case "DISCOUNTS_CREATE":
    case "DISCOUNTS_UPDATE":
    case "DISCOUNTS_DELETE":
      return discount(shop, t, payload);
    case "ORDERS_CREATE":
      return orderCreated(shop, payload);
    case "ORDERS_CANCELLED":
      // Cancelled orders can put stock back: remember the lines so those increases are explained.
      for (const l of payload.line_items ?? []) {
        if (!l.variant_id) continue;
        await db()`
          insert into naga_log.recent_order_items (shop, kind, order_id, order_name, variant_id, quantity, created_at)
          values (${shop}, 'cancel', ${payload.id}, ${payload.name}, ${l.variant_id}, ${l.quantity}, ${date(payload.cancelled_at) ?? now})`;
      }
      return db().begin((q) =>
        recordChanges(q, shop, [{
          category: "order", action: "cancelled", resourceType: "order", resourceId: payload.id,
          resourceTitle: payload.name, field: "Order cancelled", newValue: payload.cancel_reason ?? null,
          details: { total: payload.total_price, currency: payload.currency },
        }], { occurredAt: date(payload.cancelled_at) ?? now, origin: "webhook" }));
    case "ORDERS_EDITED":
      return orderEdited(shop, payload, admin);
    case "REFUNDS_CREATE":
      return refund(shop, payload, admin);
    case "FULFILLMENTS_CREATE":
      return db().begin((q) =>
        recordChanges(q, shop, [{
          category: "order", action: "fulfilled", resourceType: "order", resourceId: payload.order_id,
          resourceTitle: String(payload.name ?? "").split(".")[0] || `Order ${payload.order_id}`,
          field: "Fulfilment", newValue: [payload.tracking_company, payload.tracking_number].filter(Boolean).join(" ") || "Fulfilled",
          details: { items: (payload.line_items ?? []).reduce((n: number, l: Payload) => n + (l.quantity ?? 0), 0) },
        }], { occurredAt: date(payload.created_at) ?? now, origin: "webhook" }));
    case "THEMES_CREATE":
    case "THEMES_UPDATE":
    case "THEMES_PUBLISH":
    case "THEMES_DELETE":
      return theme(shop, t, payload);
    case "APP_UNINSTALLED":
      await db()`delete from naga_log.sessions where shop = ${shop}`;
      return;
  }
}

function date(v: unknown): Date | null {
  if (!v) return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

async function productUpdate(shop: string, p: ProductPayload & { updated_at?: string }) {
  await db().begin(async (q) => {
    const [prevRow] = await q`select * from naga_log.product_snapshots where shop = ${shop} and product_id = ${p.id} for update`;
    const updatedAt = date(p.updated_at);
    if (prevRow?.source_updated_at && updatedAt && updatedAt < prevRow.source_updated_at) return; // late, out-of-order delivery
    const vrows = await q`select * from naga_log.variant_snapshots where shop = ${shop} and product_id = ${p.id}`;
    const prevVariants = new Map<number, VariantSnap>(vrows.map((r) => [Number(r.variant_id), r as unknown as VariantSnap]));
    let prev: ProductSnap | null = prevRow
      ? { ...(prevRow as unknown as ProductSnap), variant_ids: (prevRow.variant_ids ?? []).map(Number), extra: prevRow.extra ?? null }
      : null;
    if (!prev && prevVariants.size) {
      // Variants were recorded during the first import but the product row wasn't yet: compare variants only.
      const { next: fromPayload } = diffProductUpdate(null, new Map(), p);
      prev = { ...fromPayload, variant_ids: [...prevVariants.keys()], seeded: true };
    }
    const { changes, next, nextVariants, removedVariantIds } = diffProductUpdate(prev, prevVariants, p);

    await recordChanges(q, shop, changes, { occurredAt: updatedAt ?? new Date(), origin: "webhook" });

    await q`
      insert into naga_log.product_snapshots
        (shop, product_id, title, handle, vendor, product_type, tags, body_hash, image_count, variant_ids, seeded, source_updated_at, extra)
      values (${shop}, ${next.product_id}, ${next.title}, ${next.handle}, ${next.vendor}, ${next.product_type}, ${next.tags},
              ${next.body_hash}, ${next.image_count}, ${next.variant_ids}, false, ${updatedAt}, ${next.extra ? q.json(next.extra as never) : null})
      on conflict (shop, product_id) do update set
        title = excluded.title, handle = excluded.handle, vendor = excluded.vendor, product_type = excluded.product_type,
        tags = excluded.tags, body_hash = excluded.body_hash, image_count = excluded.image_count,
        variant_ids = excluded.variant_ids, seeded = false, source_updated_at = excluded.source_updated_at, extra = excluded.extra`;
    for (const v of nextVariants) await upsertVariant(q, shop, v);
    if (removedVariantIds.length) {
      await q`delete from naga_log.variant_snapshots where shop = ${shop} and variant_id = any(${removedVariantIds})`;
    }
  });
}

export async function upsertVariant(q: Q, shop: string, v: VariantSnap, onlyIfMissing = false) {
  if (onlyIfMissing) {
    await q`
      insert into naga_log.variant_snapshots
        (shop, variant_id, product_id, product_title, variant_title, sku, price, compare_at_price, cost, inventory_item_id)
      values (${shop}, ${v.variant_id}, ${v.product_id}, ${v.product_title}, ${v.variant_title}, ${v.sku}, ${v.price},
              ${v.compare_at_price}, ${v.cost}, ${v.inventory_item_id})
      on conflict (shop, variant_id) do nothing`;
    return;
  }
  await q`
    insert into naga_log.variant_snapshots
      (shop, variant_id, product_id, product_title, variant_title, sku, price, compare_at_price, cost, inventory_item_id)
    values (${shop}, ${v.variant_id}, ${v.product_id}, ${v.product_title}, ${v.variant_title}, ${v.sku}, ${v.price},
            ${v.compare_at_price}, ${v.cost}, ${v.inventory_item_id})
    on conflict (shop, variant_id) do update set
      product_id = excluded.product_id, product_title = excluded.product_title, variant_title = excluded.variant_title,
      sku = excluded.sku, price = excluded.price, compare_at_price = excluded.compare_at_price,
      inventory_item_id = coalesce(excluded.inventory_item_id, naga_log.variant_snapshots.inventory_item_id)`;
}

async function inventoryLevel(shop: string, p: Payload) {
  const itemId = Number(p.inventory_item_id);
  const locId = Number(p.location_id);
  const available = p.available === null || p.available === undefined ? null : Number(p.available);
  const updatedAt = date(p.updated_at);
  await db().begin(async (q) => {
    const [prev] = await q`
      select available, source_updated_at from naga_log.inventory_snapshots
      where shop = ${shop} and inventory_item_id = ${itemId} and location_id = ${locId} for update`;
    if (prev?.source_updated_at && updatedAt && updatedAt < prev.source_updated_at) return;
    await q`
      insert into naga_log.inventory_snapshots (shop, inventory_item_id, location_id, available, source_updated_at)
      values (${shop}, ${itemId}, ${locId}, ${available}, ${updatedAt})
      on conflict (shop, inventory_item_id, location_id) do update set available = excluded.available, source_updated_at = excluded.source_updated_at`;
    const delta = diffInventory(prev?.available ?? null, available);
    if (delta === null) return;
    const [v] = await q`select * from naga_log.variant_snapshots where shop = ${shop} and inventory_item_id = ${itemId} limit 1`;
    const change: Change = {
      category: "inventory", action: "adjusted", resourceType: "variant",
      resourceId: v?.variant_id ?? null, productId: v?.product_id ?? null,
      resourceTitle: v?.product_title ?? `Inventory item ${itemId}`, variantTitle: v?.variant_title ?? null, sku: v?.sku ?? null,
      field: "Available", oldValue: String(prev.available), newValue: String(available), delta,
      location: await locationName(q, shop, locId),
      matchKey: { keyType: "inventory", keyId: itemId, field: "available", locationId: locId },
    };
    await recordChanges(q, shop, [change], { occurredAt: updatedAt ?? new Date(), origin: "webhook" });
  });
}

async function inventoryItem(shop: string, p: Payload) {
  const itemId = Number(p.id);
  const cost = normMoney(p.cost);
  await db().begin(async (q) => {
    const rows = await q`select * from naga_log.variant_snapshots where shop = ${shop} and inventory_item_id = ${itemId} for update`;
    if (!rows.length) return;
    const v = rows[0];
    const prevCost = v.cost === null ? null : normMoney(v.cost);
    if (prevCost === cost) return;
    await q`update naga_log.variant_snapshots set cost = ${cost} where shop = ${shop} and inventory_item_id = ${itemId}`;
    await recordChanges(q, shop, [{
      category: "cost", action: "updated", resourceType: "variant", resourceId: v.variant_id, productId: v.product_id,
      resourceTitle: v.product_title, variantTitle: v.variant_title, sku: v.sku,
      field: "Cost per item", oldValue: prevCost, newValue: cost,
      delta: prevCost !== null && cost !== null ? Number(cost) - Number(prevCost) : null,
    }], { occurredAt: date(p.updated_at) ?? new Date(), origin: "webhook" });
  });
}

async function objectChange(
  shop: string, kind: string, id: number, data: Record<string, unknown> | null, labels: Record<string, string>,
  build: (prev: Record<string, unknown> | null) => Change[], occurredAt: Date, actor?: Actor,
  carry?: (prev: Record<string, unknown> | null) => Record<string, unknown>,
) {
  await db().begin(async (q) => {
    const [prev] = await q`select data from naga_log.object_snapshots where shop = ${shop} and kind = ${kind} and object_id = ${id} for update`;
    const changes = build(prev?.data ?? null);
    if (data && carry) data = { ...data, ...carry(prev?.data ?? null) };
    if (data) {
      await q`
        insert into naga_log.object_snapshots (shop, kind, object_id, data) values (${shop}, ${kind}, ${id}, ${q.json(data as never)})
        on conflict (shop, kind, object_id) do update set data = excluded.data`;
    } else {
      await q`delete from naga_log.object_snapshots where shop = ${shop} and kind = ${kind} and object_id = ${id}`;
    }
    await recordChanges(q, shop, changes, { occurredAt, origin: "webhook", actor });
  });
  void labels;
}

type CollectionProducts = { sortOrder: string | null; ids: number[]; titles: Record<string, string>; complete: boolean };

/** The products in a collection, in the collection's own order (first 250). */
export async function fetchCollectionProducts(admin: AdminGraphql, id: number): Promise<CollectionProducts | null> {
  try {
    const res = await admin.graphql(`query($id: ID!) {
      collection(id: $id) { sortOrder products(first: 250, sortKey: COLLECTION_DEFAULT) { nodes { id title } pageInfo { hasNextPage } } } }`,
      { variables: { id: `gid://shopify/Collection/${id}` } });
    const json = (await res.json()) as { data?: { collection?: { sortOrder: string; products: { nodes: Array<{ id: string; title: string }>; pageInfo: { hasNextPage: boolean } } } | null } };
    const c = json.data?.collection;
    if (!c) return null;
    const ids = c.products.nodes.map((n) => numericId(n.id)!);
    return {
      sortOrder: c.sortOrder, ids, complete: !c.products.pageInfo.hasNextPage,
      titles: Object.fromEntries(c.products.nodes.map((n) => [String(numericId(n.id)), n.title])),
    };
  } catch {
    return null;
  }
}

/** Products added, removed or (in manually sorted collections) moved. */
export function diffCollectionProducts(prev: CollectionProducts | undefined, next: CollectionProducts | null): Array<{ field: string; oldValue: string | null; newValue: string | null; details?: Record<string, unknown> }> {
  if (!prev || !next || !prev.complete || !next.complete) return [];
  const out: Array<{ field: string; oldValue: string | null; newValue: string | null; details?: Record<string, unknown> }> = [];
  const before = new Set(prev.ids);
  const after = new Set(next.ids);
  const name = (id: number, c: CollectionProducts) => c.titles[String(id)] ?? `Product ${id}`;
  for (const id of next.ids) if (!before.has(id)) out.push({ field: "Product added", oldValue: null, newValue: name(id, next), details: { product_id: id } });
  for (const id of prev.ids) if (!after.has(id)) out.push({ field: "Product removed", oldValue: name(id, prev), newValue: null, details: { product_id: id } });
  if (next.sortOrder === "MANUAL" && prev.sortOrder === "MANUAL") {
    const kept = next.ids.filter((id) => before.has(id));
    const prevKept = prev.ids.filter((id) => after.has(id));
    const moves = kept
      .map((id, i) => ({ id, from: prevKept.indexOf(id) + 1, to: i + 1 }))
      .filter((m) => m.from !== m.to)
      .sort((a, b) => Math.abs(b.from - b.to) - Math.abs(a.from - a.to));
    if (moves.length) {
      const top = moves.slice(0, 5).map((m) => `${name(m.id, next)}: ${m.from} → ${m.to}`);
      out.push({
        field: "Product order", oldValue: null,
        newValue: `${moves.length} product${moves.length === 1 ? "" : "s"} moved`,
        details: { message: top.join("; ") + (moves.length > 5 ? `; +${moves.length - 5} more` : "") },
      });
    }
  }
  return out;
}

async function collection(shop: string, t: string, p: Payload, admin?: AdminGraphql) {
  const id = Number(p.id);
  const products = t !== "COLLECTIONS_DELETE" && admin ? await fetchCollectionProducts(admin, id) : null;
  const data = t === "COLLECTIONS_DELETE" ? null : {
    title: p.title ?? null, handle: p.handle ?? null, sort_order: p.sort_order ?? null,
    visible: p.published_at ? "Visible" : "Hidden", rules: p.rules ?? null, disjunctive: p.disjunctive ?? null,
    body: bodyHash(p.body_html), template: p.template_suffix || null,
    ...metafieldFields(p.metafields),
    ...(p.metafields !== undefined ? { mf_seen: true } : {}),
  };
  const labels: Record<string, string> = {
    title: "Title", handle: "URL handle", sort_order: "Sort order", visible: "Online store", rules: "Conditions",
    disjunctive: "Match any condition", body: "Description", template: "Theme template",
  };
  const base = { category: "collection", resourceType: "collection", resourceId: id };
  await objectChange(shop, "collection", id, data, labels, (prev) => {
    const title = (data?.title as string) ?? (prev?.title as string) ?? `Collection ${id}`;
    if (t === "COLLECTIONS_CREATE") return [{ ...base, action: "created", resourceTitle: title, field: "Collection", newValue: title }];
    if (t === "COLLECTIONS_DELETE") return [{ ...base, action: "deleted", resourceTitle: title, field: "Collection", oldValue: title }];
    // Metafields (SEO and custom fields) are compared only when Shopify included them in this notification.
    // Only once both the previous and this notification carried metafields, so turning them on doesn't log false changes.
    const allLabels = prev?.mf_seen && p.metafields !== undefined ? { ...labels, ...metafieldLabels(prev, data!) } : labels;
    // A seeded record only holds the product list; its other fields are set by this first notification.
    const fieldChanges = diffFields(prev?.seeded ? null : prev, data!, allLabels).map((d) => ({
      ...base, action: "updated", resourceTitle: title, field: d.field,
      oldValue: d.field === "Description" ? null : d.oldValue, newValue: d.field === "Description" ? "(edited)" : d.newValue,
    }));
    const memberChanges = diffCollectionProducts(prev?.products as CollectionProducts | undefined, products).map((d) => ({
      ...base, action: "updated", resourceTitle: title, field: d.field, oldValue: d.oldValue, newValue: d.newValue,
      productId: (d.details?.product_id as number | undefined) ?? null, details: d.details ?? null,
    }));
    return [...fieldChanges, ...memberChanges];
  }, date(p.updated_at) ?? new Date(), undefined, (prev) => ({
    // keep the last known product list if this notification couldn't read it, and metafields Shopify didn't include
    ...(products ? { products } : prev?.products ? { products: prev.products } : {}),
    ...(p.metafields === undefined && prev
      ? Object.fromEntries(Object.entries(prev).filter(([k]) => k.startsWith("mf:") || k === "mf_seen"))
      : {}),
  }));
}

/** SEO fields and other metafields from a notification, as flat "mf:namespace.key" entries. */
export function metafieldFields(metafields: unknown): Record<string, string | null> {
  if (!Array.isArray(metafields)) return {};
  const out: Record<string, string | null> = {};
  for (const m of metafields as Array<{ namespace?: string; key?: string; value?: unknown }>) {
    if (!m?.namespace || !m.key) continue;
    out[`mf:${m.namespace}.${m.key}`] = m.value === null || m.value === undefined ? null : String(m.value).slice(0, 500);
  }
  return out;
}

const MF_NAMES: Record<string, string> = { "mf:global.title_tag": "SEO title", "mf:global.description_tag": "SEO description" };

export function metafieldLabels(prev: Record<string, unknown> | null, next: Record<string, unknown>): Record<string, string> {
  const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(next)].filter((k) => k.startsWith("mf:")));
  return Object.fromEntries([...keys].map((k) => [k, MF_NAMES[k] ?? `Metafield ${k.slice(3)}`]));
}

/** Shipping profiles: zones, rates, conditions, shipping origins and the products using the profile. */
async function shippingProfile(shop: string, t: string, p: Payload, admin?: AdminGraphql) {
  const id = numericId(p.admin_graphql_api_id) ?? Number(p.id);
  const base = { category: "shipping", resourceType: "shipping", resourceId: id };
  const snap = t !== "PROFILES_DELETE" && admin ? await fetchShippingProfile(admin, id) : null;
  const data = t === "PROFILES_DELETE" ? null : snap ? { ...snap.data, complete: snap.complete ? "1" : "0" } : null;
  if (t !== "PROFILES_DELETE" && !data) return; // could not read it; the next notification will compare again
  const label = (k: string) => (k === "name" ? "Profile name" : k === "variants" ? "Products using this profile" : k);
  await objectChange(shop, "shipping", id, data, {}, (prev) => {
    const title = (snap?.name ?? (prev?.name as string) ?? p.name ?? `Shipping profile ${id}`) as string;
    if (t === "PROFILES_CREATE") return [{ ...base, action: "created", resourceTitle: title, field: "Shipping profile", newValue: title }];
    if (t === "PROFILES_DELETE") return [{ ...base, action: "deleted", resourceTitle: title, field: "Shipping profile", oldValue: title }];
    if (!prev || prev.complete !== "1" || data!.complete !== "1") return [];
    const keys = new Set([...Object.keys(prev), ...Object.keys(data!)].filter((k) => k !== "complete"));
    const labels = Object.fromEntries([...keys].map((k) => [k, label(k)]));
    return diffFields(prev, data!, labels).map((d) => ({
      ...base, action: "updated", resourceTitle: title, field: d.field, oldValue: d.oldValue, newValue: d.newValue,
    }));
  }, date(p.updated_at) ?? new Date());
}

async function discount(shop: string, t: string, p: Payload) {
  const id = numericId(p.admin_graphql_api_id) ?? Number(p.id);
  const data = t === "DISCOUNTS_DELETE" ? null : { title: p.title ?? null, status: p.status ?? null };
  const labels = { title: "Title", status: "Status" };
  const base = { category: "discount", resourceType: "discount", resourceId: id };
  await objectChange(shop, "discount", id, data, labels, (prev) => {
    const title = (data?.title as string) ?? (prev?.title as string) ?? `Discount ${id}`;
    if (t === "DISCOUNTS_CREATE") return [{ ...base, action: "created", resourceTitle: title, field: "Discount", newValue: title }];
    if (t === "DISCOUNTS_DELETE") return [{ ...base, action: "deleted", resourceTitle: title, field: "Discount", oldValue: title }];
    const diffs = diffFields(prev, data!, labels);
    if (!diffs.length) return [{ ...base, action: "updated", resourceTitle: title, field: "Settings", newValue: "(edited)" }];
    return diffs.map((d) => ({ ...base, action: "updated", resourceTitle: title, ...d }));
  }, date(p.updated_at) ?? new Date());
}

async function theme(shop: string, t: string, p: Payload) {
  const id = Number(p.id);
  const name = p.name ?? `Theme ${id}`;
  const base = { category: "theme", resourceType: "theme", resourceId: id, resourceTitle: name };
  const occurredAt = date(p.updated_at) ?? new Date();
  if (t === "THEMES_UPDATE") {
    // The theme editor saves often: fold saves to the same theme within 15 minutes into one row.
    const [recent] = await db()`
      update naga_log.change_log set occurred_at = ${occurredAt},
        details = jsonb_set(coalesce(details, '{}'::jsonb), '{saves}', to_jsonb(coalesce((details->>'saves')::int, 1) + 1))
      where id = (select id from naga_log.change_log where shop = ${shop} and category = 'theme' and action = 'updated'
                  and resource_id = ${id} and occurred_at > now() - interval '15 minutes' order by occurred_at desc limit 1)
      returning id`;
    if (recent) return;
  }
  const change: Change =
    t === "THEMES_CREATE" ? { ...base, action: "created", field: "Theme", newValue: name }
    : t === "THEMES_DELETE" ? { ...base, action: "deleted", field: "Theme", oldValue: name }
    : t === "THEMES_PUBLISH" ? { ...base, action: "published", field: "Live theme", newValue: name }
    : { ...base, action: "updated", field: "Theme files or settings", newValue: "(edited)", details: { saves: 1, role: p.role } };
  await db().begin((q) => recordChanges(q, shop, [change], { occurredAt, origin: "webhook", actor: NOT_REPORTED }));
}

async function orderCreated(shop: string, p: Payload) {
  const createdAt = date(p.created_at) ?? new Date();
  for (const l of p.line_items ?? []) {
    if (!l.variant_id) continue;
    await db()`
      insert into naga_log.recent_order_items (shop, kind, order_id, order_name, variant_id, quantity, created_at)
      values (${shop}, 'order', ${p.id}, ${p.name}, ${l.variant_id}, ${l.quantity}, ${createdAt})`;
  }
}

async function orderName(shop: string, orderId: number, admin?: AdminGraphql): Promise<string> {
  const [row] = await db()`select order_name from naga_log.recent_order_items where shop = ${shop} and order_id = ${orderId} limit 1`;
  if (row?.order_name) return row.order_name;
  if (admin) {
    try {
      const res = await admin.graphql(`query($id: ID!) { order(id: $id) { name } }`, { variables: { id: `gid://shopify/Order/${orderId}` } });
      const json = (await res.json()) as { data?: { order?: { name?: string } } };
      if (json.data?.order?.name) return json.data.order.name;
    } catch {
      /* fall through */
    }
  }
  return `Order ${orderId}`;
}

async function orderEdited(shop: string, p: Payload, admin?: AdminGraphql) {
  const e = p.order_edit ?? p;
  const orderId = Number(e.order_id);
  const added = (e.line_items?.additions ?? []).reduce((n: number, l: Payload) => n + (l.delta ?? 0), 0);
  const removed = (e.line_items?.removals ?? []).reduce((n: number, l: Payload) => n + (l.delta ?? 0), 0);
  const name = await orderName(shop, orderId, admin);
  await db().begin((q) => recordChanges(q, shop, [{
    category: "order", action: "edited", resourceType: "order", resourceId: orderId, resourceTitle: name,
    field: "Order edited", newValue: [added ? `${added} item(s) added` : "", removed ? `${removed} item(s) removed` : ""].filter(Boolean).join(", ") || "(edited)",
    details: { staff_note: e.staff_note ?? null },
  }], { occurredAt: date(e.committed_at ?? e.created_at) ?? new Date(), origin: "webhook" }));
}

async function refund(shop: string, p: Payload, admin?: AdminGraphql) {
  const orderId = Number(p.order_id);
  const name = await orderName(shop, orderId, admin);
  const createdAt = date(p.created_at) ?? new Date();
  for (const r of p.refund_line_items ?? []) {
    if (r.restock_type && r.restock_type !== "no_restock" && r.line_item?.variant_id) {
      await db()`
        insert into naga_log.recent_order_items (shop, kind, order_id, order_name, variant_id, quantity, created_at)
        values (${shop}, 'refund', ${orderId}, ${name}, ${r.line_item.variant_id}, ${r.quantity}, ${createdAt})`;
    }
  }
  const amount = (p.transactions ?? [])
    .filter((x: Payload) => x.kind === "refund" && x.status !== "failure")
    .reduce((n: number, x: Payload) => n + Number(x.amount ?? 0), 0);
  const items = (p.refund_line_items ?? []).reduce((n: number, r: Payload) => n + (r.quantity ?? 0), 0);
  await db().begin((q) => recordChanges(q, shop, [{
    category: "order", action: "refunded", resourceType: "order", resourceId: orderId, resourceTitle: name,
    field: "Refund", newValue: amount ? String(Math.round(amount * 100) / 100) : null,
    details: { items, note: p.note ?? null },
  }], { occurredAt: createdAt, origin: "webhook" }));
}
