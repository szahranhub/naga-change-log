import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { CATEGORIES, SHOP_TZ, parseFilters, queryLog } from "../lib/query.server";
import { describeRow, formatValue } from "../lib/format";
import { getSettings } from "../lib/settings.server";

/** CSV of the log with the same filters as the page (up to 20,000 rows). */
export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const f = parseFilters(new URL(request.url));
  const { hiddenActors } = await getSettings(session.shop);
  const { rows } = await queryLog(session.shop, { ...f, page: 1, hidden: hiddenActors }, 20_000, 0);
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: SHOP_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const header = ["Time (Cairo)", "Type", "Change", "Item", "Variant", "SKU", "Location", "Before", "After", "Difference", "Who", "Email", "Source"];
  const lines = [header];
  for (const r of rows) {
    const d = describeRow(r);
    lines.push([
      fmt.format(new Date(r.occurred_at)), CATEGORIES[r.category] ?? r.category, d.what, d.title, r.variant_title ?? "",
      r.sku ?? "", r.location ?? "", formatValue(r.category, r.old_value) ?? "", formatValue(r.category, r.new_value) ?? "",
      r.delta ?? "", r.actor_name, r.actor_email ?? "", r.origin,
    ].map(String));
  }
  const csv = "﻿" + lines.map((l) => l.map(cell).join(",")).join("\r\n");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="change-log.csv"`,
    },
  });
}

function cell(v: string) {
  // Quote every cell, and stop spreadsheet apps from treating values as formulas.
  const safe = /^[=+\-@]/.test(v) && !/^-?\d/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}
