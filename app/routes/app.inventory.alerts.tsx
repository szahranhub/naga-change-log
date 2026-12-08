import { useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ } from "../lib/query.server";
import { daysAgo, movements, todayInShop } from "../lib/inventory.server";
import { getSettings } from "../lib/settings.server";
import { DateRange, InventoryTabs, downloadCsv } from "../components/InventoryTabs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const p = new URL(request.url).searchParams;
  const from = DATE.test(p.get("from") ?? "") ? p.get("from")! : daysAgo(29);
  const to = DATE.test(p.get("to") ?? "") ? p.get("to")! : todayInShop();
  const { unexplainedMinUnits } = await getSettings(session.shop);
  const [list, last30] = await Promise.all([
    movements(session.shop, { from, to, reason: "unexplained_drop", minUnits: unexplainedMinUnits, limit: 1000 }),
    movements(session.shop, { from: daysAgo(29), to: todayInShop(), reason: "unexplained_drop", minUnits: unexplainedMinUnits, limit: 999 }),
  ]);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const rows = list.rows.map((r) => ({
    id: r.id, when: fmt.format(new Date(r.occurred_at)), title: r.resource_title ?? "Item", variant: r.variant_title, sku: r.sku,
    location: r.location, before: r.old_value, after: r.new_value, delta: Number(r.delta ?? 0), productId: r.product_id,
  }));
  return { from, to, minUnits: unexplainedMinUnits, rows, alertCount: last30.rows.length, units: rows.reduce((n, r) => n - r.delta, 0) };
}

export default function Alerts() {
  const d = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const setRange = (from: string, to: string) => {
    const next = new URLSearchParams(params);
    next.set("from", from);
    next.set("to", to);
    setParams(next);
  };

  return (
    <s-page heading="Inventory" inlineSize="large">
      <s-button
        slot="secondary-actions"
        disabled={!d.rows.length}
        onClick={() => downloadCsv(`unexplained-stock-drops-${d.from}-to-${d.to}.csv`,
          ["When (Cairo)", "Product", "Variant", "SKU", "Location", "Before", "After", "Units lost"],
          d.rows.map((r) => [r.when, r.title, r.variant, r.sku, r.location, r.before, r.after, -r.delta]))}
      >
        Export CSV
      </s-button>
      <InventoryTabs current="/app/inventory/alerts" alerts={d.alertCount} />

      <s-banner tone={d.rows.length ? "critical" : "success"} heading={d.rows.length
        ? `${d.rows.length} unexplained drop${d.rows.length === 1 ? "" : "s"}: ${d.units.toLocaleString("en")} unit${d.units === 1 ? "" : "s"}`
        : "No unexplained stock drops in this period"}>
        {`Stock that went down by ${d.minUnits} or more with no matching order, refund, staff edit in this app, or app behind it. `}
        Causes include shrinkage or damage, counting mistakes, manual edits in the regular Shopify admin, or an app misbehaving.
        Making stock corrections on the Edit prices & stock page keeps them out of this list.
      </s-banner>

      <s-section>
        <s-stack direction="inline" gap="base" alignItems="end" justifyContent="space-between">
          <DateRange from={d.from} to={d.to} onChange={setRange} />
          <s-link href="/app/settings">{`Alert threshold: ${d.minUnits} unit${d.minUnits === 1 ? "" : "s"}`}</s-link>
        </s-stack>
      </s-section>

      {d.rows.length > 0 && (
        <s-section padding="none">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="secondary">When</s-table-header>
              <s-table-header listSlot="primary">Item</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Before</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">After</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Units lost</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {d.rows.map((r) => (
                <s-table-row key={r.id} clickDelegate={`al-${r.id}`}>
                  <s-table-cell><s-text color="subdued">{r.when}</s-text></s-table-cell>
                  <s-table-cell>
                    <s-stack gap="none">
                      <s-link id={`al-${r.id}`} href={`/app/log/${r.id}`}>{r.title}</s-link>
                      <s-text color="subdued">{[r.variant, r.sku ? `SKU ${r.sku}` : null, r.location].filter(Boolean).join(" · ")}</s-text>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{r.before ?? "—"}</s-table-cell>
                  <s-table-cell>{r.after ?? "—"}</s-table-cell>
                  <s-table-cell><s-badge tone="critical">{String(-r.delta)}</s-badge></s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </s-page>
  );
}
