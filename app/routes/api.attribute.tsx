import { timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import { db } from "../db.server";
import { normMoney, numericId } from "../lib/diff";
import { matchLateIntents } from "../lib/webhooks.server";

/**
 * Lets another app (for example Sync Pro) say which person it is acting for, just before it writes to Shopify.
 * The change notification that follows is then logged under that person's name.
 *
 * POST /api/attribute   header  x-naga-secret: <NAGA_ATTRIBUTION_SECRET>
 * { "shop": "store.myshopify.com", "actor": { "name": "Ahmed", "email": "a@x.com" }, "source": "Sync Pro",
 *   "items": [ { "field": "available", "inventoryItemId": 123, "locationId": 456, "newValue": 12 },
 *              { "field": "price" | "compare_at_price", "variantId": 789, "newValue": "250.00" } ] }
 */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  const secret = process.env.NAGA_ATTRIBUTION_SECRET ?? "";
  const given = request.headers.get("x-naga-secret") ?? "";
  const ok = secret.length >= 16 && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!ok) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    shop?: string; actor?: { name?: string; email?: string }; source?: string;
    items?: Array<{ field?: string; inventoryItemId?: string | number; locationId?: string | number; variantId?: string | number; newValue?: string | number | null }>;
  } | null;
  const name = body?.actor?.name?.trim().slice(0, 120);
  if (!body?.shop || !name || !Array.isArray(body.items) || !body.items.length) {
    return Response.json({ error: "shop, actor.name and items are required" }, { status: 400 });
  }
  if (body.items.length > 1000) return Response.json({ error: "At most 1000 items per call" }, { status: 400 });
  const [shop] = await db()`select shop from naga_log.shops where shop = ${body.shop}`;
  if (!shop) return Response.json({ error: "Unknown shop" }, { status: 404 });

  const via = body.source?.trim().slice(0, 40);
  const actorName = via ? `${name} (via ${via})` : name;
  const email = body.actor?.email?.trim().slice(0, 200) || null;
  const rows: Array<Record<string, unknown>> = [];
  for (const it of body.items) {
    const isInv = it.field === "available";
    if (!isInv && it.field !== "price" && it.field !== "compare_at_price") continue;
    const keyId = numericId(isInv ? it.inventoryItemId : it.variantId);
    if (!keyId) continue;
    const newValue = isInv ? String(Number(it.newValue)) : normMoney(it.newValue, it.field === "compare_at_price");
    rows.push({
      shop: body.shop, key_type: isInv ? "inventory" : "variant", key_id: keyId,
      location_id: isInv ? numericId(it.locationId) : null, field: it.field, new_value: newValue,
      actor_name: actorName, actor_email: email,
    });
  }
  if (!rows.length) return Response.json({ error: "No valid items" }, { status: 400 });
  await db()`insert into naga_log.pending_edits ${db()(rows as never)}`;
  await matchLateIntents(body.shop).catch((err) => console.error("matchLateIntents failed", err));
  return Response.json({ ok: true, recorded: rows.length });
}
