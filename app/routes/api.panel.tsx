import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { db } from "../db.server";
import { SHOP_TZ } from "../lib/query.server";
import { CATEGORIES } from "../lib/categories";
import { describeRow, formatValue } from "../lib/format";
import { currentViewers, recordPresence, resolveProductPending } from "../lib/presence.server";

/**
 * Used by the card on the product page in Shopify admin. Each call records that the signed-in person has the
 * product open, and returns the product's latest changes and who else has it open.
 */
async function handle(request: Request) {
  const { session, cors } = await authenticate.admin(request);
  const url = new URL(request.url);
  let productId = Number(url.searchParams.get("productId"));
  let kind: "product" | "collection" = url.searchParams.get("kind") === "collection" ? "collection" : "product";
  if (!productId && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { productId?: string | number; kind?: string };
    kind = body.kind === "collection" ? "collection" : "product";
    productId = Number(String(body.productId ?? "").replace(/\D/g, ""));
  }
  if (!productId) return cors(Response.json({ error: "productId missing" }, { status: 400 }));

  const user = session.onlineAccessInfo?.associated_user;
  const me = user
    ? {
        userId: Number(user.id),
        name: `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim() || user.email || `Staff ${user.id}`,
        email: user.email ?? null,
        role: (user.account_owner ? "owner" : user.collaborator ? "collaborator" : "staff") as "owner" | "collaborator" | "staff",
      }
    : null;
  if (me) await recordPresence(session.shop, productId, me);
  await resolveProductPending(session.shop, productId, kind).catch(() => {});

  const [rows, viewers] = await Promise.all([
    db()`
      select id, occurred_at, category, action, resource_type, resource_title, variant_title, sku, field, old_value, new_value,
             location, details, actor_name, actor_type
      from naga_log.change_log
      where shop = ${session.shop}
        and ${kind === "collection" ? db()`category = 'collection' and resource_id = ${productId}` : db()`product_id = ${productId}`}
      order by occurred_at desc, id desc limit 5`,
    currentViewers(session.shop, productId),
  ]);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return cors(Response.json({
    me: me ? { name: me.name, role: me.role } : null,
    viewers: viewers.filter((v) => !me || v.userId !== me.userId).map((v) => ({ name: v.name, role: v.role })),
    changes: rows.map((r) => {
      const d = describeRow(r as never);
      const before = formatValue(r.category, r.old_value);
      const after = formatValue(r.category, r.new_value);
      return {
        id: Number(r.id),
        when: fmt.format(new Date(r.occurred_at)),
        what: [CATEGORIES[r.category] === d.what ? null : d.what, r.variant_title].filter(Boolean).join(" · ") || CATEGORIES[r.category],
        values: before || after ? `${before ?? "—"} → ${after ?? "—"}` : null,
        who: r.actor_name as string,
      };
    }),
    logUrl: `/app/log?q=${encodeURIComponent((rows[0]?.resource_title as string | undefined) ?? "")}`,
  }));
}

/** Keep a short trail of card requests, to diagnose connection problems (no tokens or personal data stored). */
async function logged(request: Request) {
  const meta = { method: request.method, origin: request.headers.get("origin"), auth: request.headers.has("authorization") };
  let status = 0;
  let note: string | null = null;
  try {
    const res = await handle(request);
    status = res.status;
    return res;
  } catch (err) {
    if (err instanceof Response) {
      status = err.status;
      note = (err.headers.get("x-shopify-retry-invalid-session-request") ? "invalid session; " : "") + (err.headers.get("location") ?? "");
      throw err;
    }
    status = 500;
    note = (err as Error).message?.slice(0, 300) ?? String(err);
    throw err;
  } finally {
    await db()`insert into naga_log.panel_requests (method, origin, has_auth, status, note)
               values (${meta.method}, ${meta.origin}, ${meta.auth}, ${status}, ${note})`.catch(() => {});
    await db()`delete from naga_log.panel_requests where at < now() - interval '2 days'`.catch(() => {});
  }
}

export const loader = ({ request }: LoaderFunctionArgs) => logged(request);
export const action = ({ request }: ActionFunctionArgs) => logged(request);
