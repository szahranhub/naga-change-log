// Turns Shopify activity records (the Events API) into log entries and works out who made a change.
// Pure functions only.
import { numericId, stripHtml, type Change } from "./diff";

export type ShopifyEvent = {
  id: string;
  action: string;
  message: string;
  createdAt: string;
  appTitle: string | null;
  attributeToApp: boolean;
  attributeToUser: boolean;
  subjectType?: string | null;
  subjectId?: string | null;
  arguments?: unknown[] | null;
};

export type Actor = { type: string; name: string };

export const APP_TITLE = "Naga Change Log";

/** Who or what Shopify says made the change. Staff names are hidden by Shopify on this plan. */
export function actorFromEvent(e: Pick<ShopifyEvent, "appTitle" | "attributeToApp" | "attributeToUser" | "subjectType">): Actor {
  const app = e.appTitle ?? null;
  if (app === APP_TITLE) return { type: "staff", name: "Staff (this app)" };
  if (app === "Shopify Web" || (e.attributeToUser && !app)) return { type: "staff_admin", name: "Staff (Shopify admin)" };
  if (app === "Shopify Mobile" || app === "Shopify Mobile for iPhone" || app === "Shopify Mobile for Android")
    return { type: "staff_admin", name: "Staff (Shopify mobile app)" };
  if (app === "Point of Sale") return { type: "staff_admin", name: "Staff (Point of Sale)" };
  if (app === "Online Store" && !e.attributeToUser) return { type: "customer", name: "Customer (online store)" };
  if (e.attributeToApp && app) return { type: "app", name: app };
  return { type: "shopify", name: "Shopify" };
}

const NOISE_ACTIONS = new Set([
  "mail_sent", "placed", "order_placed", "confirmed", "confirmation_number_generated",
  "chargeback_risk_assessed", "sale_success", "sale_pending", "sale_failure", "sale_error",
  "authorization_success", "authorization_pending", "authorization_failure", "authorization_error",
  "capture_success", "capture_pending", "capture_failure", "capture_error",
  "void_success", "void_failure", "contact_info_changed", "order_paid",
]);

const ORDER_ACTION = /cancel|refund|fulfil|edit|archiv|close|reopen|restock|note|return|tag|marked/i;

function subjectCategory(subjectType: string | null | undefined): { category: string; resourceType: string } {
  switch (subjectType) {
    case "PRODUCT":
      return { category: "product", resourceType: "product" };
    case "COLLECTION":
      return { category: "collection", resourceType: "collection" };
    case "PRICE_RULE":
    case "DISCOUNT_AUTOMATIC_BXGY":
    case "DISCOUNT_AUTOMATIC_NODE":
    case "DISCOUNT_CODE_NODE":
    case "DISCOUNT_NODE":
      return { category: "discount", resourceType: "discount" };
    case "ORDER":
      return { category: "order", resourceType: "order" };
    case "PAGE":
    case "ARTICLE":
    case "BLOG":
      return { category: "content", resourceType: (subjectType ?? "content").toLowerCase() };
    default:
      return { category: "other", resourceType: (subjectType ?? "other").toLowerCase() };
  }
}

/** Title between the link tags in messages such as "... a product on Online Store: <a ...>Title</a>." */
function linkedTitle(message: string): string | null {
  const m = message.match(/<a [^>]*>([\s\S]*?)<\/a>/i);
  return m ? stripHtml(m[1]) : null;
}

/**
 * mode "live": only product events Shopify reports that webhooks don't explain (created, deleted, status, channels).
 * mode "backfill": the useful history from before the app was installed.
 */
export function classifyEvent(e: ShopifyEvent, mode: "live" | "backfill"): (Change & { actor: Actor }) | null {
  if (NOISE_ACTIONS.has(e.action)) return null;
  if (!e.message || e.message.startsWith("Unknown event")) return null;
  const st = e.subjectType ?? null;
  if (st === "CUSTOMER" || st === "PRODUCT_VARIANT" || st === "DRAFT_ORDER" || st === null) return null;

  const { category, resourceType } = subjectCategory(st);
  const text = stripHtml(e.message);
  const title = linkedTitle(e.message);
  const actor = actorFromEvent(e);
  const id = numericId(e.subjectId);
  const base = {
    resourceType,
    resourceId: id,
    productId: st === "PRODUCT" ? id : null,
    resourceTitle: title,
    details: { message: text, action: e.action, app: e.appTitle },
    actor,
  };

  if (st === "PRODUCT") {
    if (e.action === "create") return { ...base, category: "product", action: "created", field: "Product", newValue: title };
    if (e.action === "destroy") return { ...base, category: "product", action: "deleted", field: "Product", oldValue: title ?? text };
    if (e.action === "status_changed") {
      const arg = (e.arguments ?? [])[0] as { previous_status?: string; new_status?: string } | undefined;
      return {
        ...base, category: "status", action: "updated", field: "Status",
        oldValue: arg?.previous_status ?? null, newValue: arg?.new_status ?? null,
      };
    }
    if (e.action === "published" || e.action === "unpublished") {
      // One record per sales channel; keep the online store only, otherwise one change shows up 8 times.
      if (!/ on Online Store:/i.test(e.message) && !/ from Online Store:/i.test(e.message)) return null;
      return {
        ...base, category: "channel", action: e.action, field: "Online Store",
        newValue: e.action === "published" ? "Visible" : "Hidden",
      };
    }
    if (mode === "live") return null;
    return { ...base, category: "product", action: e.action, field: null, newValue: null };
  }

  if (mode === "live") return null;

  if (st === "ORDER") {
    if (!ORDER_ACTION.test(e.action) && !e.attributeToUser) return null;
    return { ...base, category: "order", action: e.action, resourceTitle: title ?? null };
  }
  if (category === "other" && !e.attributeToUser && !e.attributeToApp) return null;
  return { ...base, category, action: e.action };
}
