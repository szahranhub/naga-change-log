// Pure comparison logic: given the last known state and a Shopify payload, work out what changed.
// No database or network access here, so it can be tested on its own.
import { createHash } from "node:crypto";
import { normMoney, numericId } from "./money";

export { normMoney, numericId };

export type Change = {
  category: string;
  action: string;
  resourceType: string;
  resourceId: number | null;
  productId?: number | null;
  resourceTitle?: string | null;
  variantTitle?: string | null;
  sku?: string | null;
  field?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  delta?: number | null;
  location?: string | null;
  details?: Record<string, unknown> | null;
  // used to match edits made in this app's editor
  matchKey?: { keyType: "variant" | "inventory"; keyId: number; field: string; locationId?: number | null };
};

export type ProductSnap = {
  product_id: number;
  title: string | null;
  handle: string | null;
  vendor: string | null;
  product_type: string | null;
  tags: string | null;
  body_hash: string | null;
  image_count: number | null;
  variant_ids: number[];
  seeded: boolean;
  /** Options, theme template, SEO fields and metafields, keyed by display name. Null until first seen. */
  extra?: Record<string, string | null> | null;
};

export type VariantSnap = {
  variant_id: number;
  product_id: number;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  price: string | null;
  compare_at_price: string | null;
  cost: string | null;
  inventory_item_id: number | null;
};

export type ProductPayload = {
  id: number;
  title?: string;
  handle?: string;
  vendor?: string;
  product_type?: string;
  tags?: string | string[];
  body_html?: string | null;
  images?: unknown[];
  media?: unknown[];
  options?: Array<{ name?: string; values?: string[] }>;
  template_suffix?: string | null;
  metafields?: Array<{ namespace?: string; key?: string; value?: unknown }>;
  variants?: Array<{
    id: number;
    title?: string;
    sku?: string | null;
    price?: string | number | null;
    compare_at_price?: string | number | null;
    inventory_item_id?: number | null;
  }>;
};

export function normTags(v: unknown): string {
  const list = Array.isArray(v) ? v : String(v ?? "").split(",");
  return list
    .map((t) => String(t).trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
    .join(", ");
}

export function bodyHash(html: unknown): string {
  const text = String(html ?? "").replace(/\s+/g, " ").trim();
  return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

export function normText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** Variant title Shopify uses when a product has no options. */
function cleanVariantTitle(t: string | null | undefined): string | null {
  if (!t || t === "Default Title") return null;
  return t;
}

export function diffProductUpdate(
  prev: ProductSnap | null,
  prevVariants: Map<number, VariantSnap>,
  p: ProductPayload,
): { changes: Change[]; next: ProductSnap; nextVariants: VariantSnap[]; removedVariantIds: number[] } {
  const title = normText(p.title);
  const imageCount = Array.isArray(p.media) ? p.media.length : Array.isArray(p.images) ? p.images.length : null;
  const next: ProductSnap = {
    product_id: p.id,
    title,
    handle: normText(p.handle),
    vendor: normText(p.vendor),
    product_type: normText(p.product_type),
    tags: normTags(p.tags),
    body_hash: bodyHash(p.body_html),
    image_count: imageCount,
    variant_ids: (p.variants ?? []).map((v) => v.id),
    seeded: false,
    extra: productExtra(p, prev?.extra ?? null),
  };
  const changes: Change[] = [];
  const base = { resourceType: "product", resourceId: p.id, productId: p.id, resourceTitle: title };

  if (prev) {
    const fields: Array<[keyof ProductSnap, string]> = [
      ["title", "Title"],
      ["handle", "URL handle"],
      ["vendor", "Vendor"],
      ["product_type", "Product type"],
      ["tags", "Tags"],
    ];
    for (const [key, label] of fields) {
      const a = (prev[key] as string | null) ?? null;
      const b = (next[key] as string | null) ?? null;
      if ((a ?? "") !== (b ?? "")) {
        changes.push({ ...base, category: "product", action: "updated", field: label, oldValue: a, newValue: b });
      }
    }
    // Options, theme template, SEO and metafields: compared once a previous notification recorded them.
    if (prev.extra && next.extra) {
      const mfComparable = prev.extra["__mf_seen"] === "1" && p.metafields !== undefined;
      const keys = new Set([...Object.keys(prev.extra), ...Object.keys(next.extra)]);
      for (const k of keys) {
        if (k.startsWith("__")) continue;
        if (k.startsWith("SEO ") || k.startsWith("Metafield ")) {
          if (!mfComparable) continue;
        }
        const a = prev.extra[k] ?? null;
        const b = next.extra[k] ?? null;
        if ((a ?? "") !== (b ?? "")) {
          changes.push({ ...base, category: "product", action: "updated", field: k, oldValue: a, newValue: b });
        }
      }
    }
    // A seeded baseline came from a different API, so formatting can differ: only compare these after the first webhook.
    if (!prev.seeded) {
      if (prev.body_hash && prev.body_hash !== next.body_hash) {
        changes.push({ ...base, category: "product", action: "updated", field: "Description", oldValue: null, newValue: "(edited)" });
      }
      if (prev.image_count !== null && next.image_count !== null && prev.image_count !== next.image_count) {
        changes.push({
          ...base, category: "product", action: "updated", field: "Media count",
          oldValue: String(prev.image_count), newValue: String(next.image_count),
          delta: next.image_count - prev.image_count,
        });
      }
    }
  }

  const nextVariants: VariantSnap[] = [];
  for (const v of p.variants ?? []) {
    const pv = prevVariants.get(v.id);
    const nv: VariantSnap = {
      variant_id: v.id,
      product_id: p.id,
      product_title: title,
      variant_title: cleanVariantTitle(v.title),
      sku: normText(v.sku),
      price: normMoney(v.price),
      compare_at_price: normMoney(v.compare_at_price, true),
      cost: pv?.cost ?? null,
      inventory_item_id: v.inventory_item_id ?? pv?.inventory_item_id ?? null,
    };
    nextVariants.push(nv);
    const vbase = {
      resourceType: "variant", resourceId: v.id, productId: p.id, resourceTitle: title,
      variantTitle: nv.variant_title, sku: nv.sku,
    };
    if (!pv) {
      if (prev && !prev.variant_ids.includes(v.id)) {
        changes.push({ ...vbase, category: "variant", action: "created", field: "Variant", newValue: nv.variant_title ?? "Default" });
      }
      continue;
    }
    if (pv.price !== nv.price) {
      changes.push({
        ...vbase, category: "price", action: "updated", field: "Price", oldValue: pv.price, newValue: nv.price,
        delta: pv.price !== null && nv.price !== null ? Number(nv.price) - Number(pv.price) : null,
        matchKey: { keyType: "variant", keyId: v.id, field: "price" },
      });
    }
    if (pv.compare_at_price !== nv.compare_at_price) {
      changes.push({
        ...vbase, category: "compare_at_price", action: "updated", field: "Compare-at price",
        oldValue: pv.compare_at_price, newValue: nv.compare_at_price,
        matchKey: { keyType: "variant", keyId: v.id, field: "compare_at_price" },
      });
    }
    if ((pv.sku ?? "") !== (nv.sku ?? "")) {
      changes.push({ ...vbase, category: "variant", action: "updated", field: "SKU", oldValue: pv.sku, newValue: nv.sku });
    }
    if ((pv.variant_title ?? "") !== (nv.variant_title ?? "") && pv.variant_title !== null) {
      changes.push({ ...vbase, category: "variant", action: "updated", field: "Variant name", oldValue: pv.variant_title, newValue: nv.variant_title });
    }
  }

  // Shopify includes at most 100 variants in a product webhook, so only report removals when the list is complete.
  const removedVariantIds: number[] = [];
  const payloadIds = new Set(next.variant_ids);
  if (prev && (p.variants?.length ?? 0) < 100) {
    for (const id of prev.variant_ids) {
      if (!payloadIds.has(id)) {
        removedVariantIds.push(id);
        const pv = prevVariants.get(id);
        changes.push({
          resourceType: "variant", resourceId: id, productId: p.id, resourceTitle: title,
          variantTitle: pv?.variant_title ?? null, sku: pv?.sku ?? null,
          category: "variant", action: "deleted", field: "Variant", oldValue: pv?.variant_title ?? "Default",
        });
      }
    }
  }

  return { changes, next, nextVariants, removedVariantIds };
}

export function diffInventory(prevAvailable: number | null | undefined, nextAvailable: number | null): number | null {
  if (prevAvailable === null || prevAvailable === undefined || nextAvailable === null) return null;
  const d = nextAvailable - prevAvailable;
  return d === 0 ? null : d;
}

/** Compare selected keys of two plain objects and describe the differences. */
export function diffFields(
  prev: Record<string, unknown> | null,
  next: Record<string, unknown>,
  labels: Record<string, string>,
): Array<{ field: string; oldValue: string | null; newValue: string | null }> {
  if (!prev) return [];
  const out: Array<{ field: string; oldValue: string | null; newValue: string | null }> = [];
  for (const [key, label] of Object.entries(labels)) {
    const a = stringify(prev[key]);
    const b = stringify(next[key]);
    if ((a ?? "") !== (b ?? "")) out.push({ field: label, oldValue: a, newValue: b });
  }
  return out;
}

function stringify(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Plain text from Shopify's activity-record HTML. */
export function stripHtml(s: string | null | undefined): string {
  return String(s ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const MF_NAMES: Record<string, string> = { "global.title_tag": "SEO title", "global.description_tag": "SEO description" };

/** Product fields beyond the basics, as display name -> value. Metafields Shopify didn't include are carried over. */
export function productExtra(p: ProductPayload, prev: Record<string, string | null> | null): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (Array.isArray(p.options)) {
    out["Options"] = p.options
      .filter((o) => o?.name && o.name !== "Title")
      .map((o) => `${o.name}: ${(o.values ?? []).join(", ")}`)
      .join(" | ") || null;
  } else if (prev && "Options" in prev) out["Options"] = prev["Options"];
  out["Theme template"] = p.template_suffix || null;
  if (Array.isArray(p.metafields)) {
    out["__mf_seen"] = "1";
    for (const m of p.metafields) {
      if (!m?.namespace || !m.key) continue;
      const name = MF_NAMES[`${m.namespace}.${m.key}`] ?? `Metafield ${m.namespace}.${m.key}`;
      out[name] = m.value === null || m.value === undefined ? null : String(m.value).slice(0, 500);
    }
  } else if (prev) {
    for (const [k, v] of Object.entries(prev)) if (k === "__mf_seen" || k.startsWith("SEO ") || k.startsWith("Metafield ")) out[k] = v;
  }
  return out;
}
