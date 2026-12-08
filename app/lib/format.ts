// Display helpers shared by the log page and the CSV export.

const MONEY = new Set(["price", "compare_at_price", "cost"]);

export function formatValue(category: string, v: string | null): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (MONEY.has(category) && v !== "(edited)") {
    const n = Number(v);
    return Number.isFinite(n) ? `EGP ${n.toLocaleString("en", { maximumFractionDigits: 2 })}` : v;
  }
  if (category === "status") return v.charAt(0).toUpperCase() + v.slice(1);
  return v.length > 160 ? v.slice(0, 157) + "…" : v;
}

const ACTION_WORDS: Record<string, string> = {
  created: "Created", deleted: "Deleted", updated: "Changed", adjusted: "Adjusted", published: "Published",
  unpublished: "Unpublished", cancelled: "Cancelled", refunded: "Refunded", fulfilled: "Fulfilled", edited: "Edited",
};

export function describeRow(r: {
  category: string; action: string; resource_type: string; resource_title: string | null; variant_title: string | null;
  sku: string | null; field: string | null; location: string | null; details: Record<string, unknown> | null;
}) {
  const title = r.resource_title || `${r.resource_type.charAt(0).toUpperCase()}${r.resource_type.slice(1)}`;
  const subtitle = [r.variant_title, r.sku ? `SKU ${r.sku}` : null, r.location].filter(Boolean).join(" · ") || null;
  const verb = ACTION_WORDS[r.action] ?? r.action.replace(/_/g, " ");
  let what = r.field ? `${verb}: ${r.field}` : verb;
  const message = typeof r.details?.message === "string" ? (r.details.message as string) : null;
  if (!r.field && message) what = message;
  const saves = Number(r.details?.saves ?? 0);
  if (r.category === "theme" && saves > 1) what += ` (${saves} saves)`;
  return { title, subtitle, what };
}

export function actorTone(type: string): "success" | "info" | "warning" | "neutral" | "caution" | "critical" {
  switch (type) {
    case "staff": return "success";
    case "staff_admin": return "info";
    case "likely": return "info";
    case "app": return "warning";
    case "order":
    case "customer": return "neutral";
    case "pending": return "neutral";
    default: return "caution";
  }
}
