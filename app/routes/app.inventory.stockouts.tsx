import { useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ } from "../lib/query.server";
import { daysAgo, movements, stockOuts, todayInShop } from "../lib/inventory.server";
import { getSettings } from "../lib/settings.server";
import { DateRange, InventoryTabs, downloadCsv, formatDuration } from "../components/InventoryTabs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const p = new URL(request.url).searchParams;
  const from = DATE.test(p.get("from") ?? "") ? p.get("from")! : daysAgo(29);
  const to = DATE.test(p.get("to") ?? "") ? p.get("to")! : todayInShop();
  const onlyOpen = p.get("open") === "1";
  const includeBefore = p.get("before") === "1";
  const { unexplainedMinUnits } = await getSettings(session.shop);
  const [rows, alerts] = await Promise.all([
    stockOuts(session.shop, from, to, onlyOpen, includeBefore),
    movements(session.shop, { from: daysAgo(29), to: todayInShop(), reason: "unexplained_drop", minUnits: unexplainedMinUnits, limit: 999 }),
  ]);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const now = Date.now();
  return {
    from, to, onlyOpen, includeBefore, alertCount: alerts.rows.length,
    rows: rows.map((r, i) => {
      const outMs = r.out_at ? new Date(r.out_at).getTime() : null;
      const backMs = r.back_at ? new Date(r.back_at).getTime() : null;
      return {
        key: `${r.variant_id}-${i}`, productId: r.product_id, title: r.product_title ?? "Product", variant: r.variant_title, sku: r.sku,
        out: r.out_at ? fmt.format(new Date(r.out_at)) : "Before tracking began",
        back: r.back_at ? fmt.format(new Date(r.back_at)) : null,
        duration: outMs ? formatDuration((backMs ?? now) - outMs) : null,
        stillOut: !r.back_at, current: r.current,
      };
    }),
  };
}

export default function StockOuts() {
  const d = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    setParams(next);
  };
  const open = d.rows.filter((r) => r.stillOut).length;

  return (
    <s-page heading="Inventory" inlineSize="large">
      <s-button
        slot="secondary-actions"
        disabled={!d.rows.length}
        onClick={() => downloadCsv(`stock-outs-${d.from}-to-${d.to}.csv`,
          ["Product", "Variant", "SKU", "Out of stock", "Back in stock", "Unavailable for", "Stock now"],
          d.rows.map((r) => [r.title, r.variant, r.sku, r.out, r.back ?? "Still out", r.duration, r.current]))}
      >
        Export CSV
      </s-button>
      <InventoryTabs current="/app/inventory/stockouts" alerts={d.alertCount} />

      <s-section>
        <s-stack gap="base">
          <DateRange from={d.from} to={d.to} onChange={(from, to) => update({ from, to })} />
          <s-stack direction="inline" gap="large">
            <s-checkbox label="Only variants still out of stock" checked={d.onlyOpen} onChange={(e) => update({ open: e.currentTarget.checked ? "1" : null })} />
            <s-checkbox
              label="Include variants already out when tracking began"
              details="Can include many old or discontinued products."
              checked={d.includeBefore}
              onChange={(e) => update({ before: e.currentTarget.checked ? "1" : null })}
            />
          </s-stack>
          <s-text color="subdued">{`${d.rows.length} stock-out${d.rows.length === 1 ? "" : "s"} · ${open} still out of stock`}</s-text>
        </s-stack>
      </s-section>

      <s-section padding="none">
        {d.rows.length === 0 ? (
          <s-box padding="large"><s-paragraph color="subdued">No variant ran out of stock in this period.</s-paragraph></s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Item</s-table-header>
              <s-table-header listSlot="labeled">Out of stock</s-table-header>
              <s-table-header listSlot="labeled">Back in stock</s-table-header>
              <s-table-header listSlot="labeled">Unavailable for</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Stock now</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {d.rows.map((r) => (
                <s-table-row key={r.key}>
                  <s-table-cell>
                    <s-stack gap="none">
                      {r.productId ? <s-link href={`shopify://admin/products/${r.productId}`} target="_blank">{r.title}</s-link> : <s-text>{r.title}</s-text>}
                      <s-text color="subdued">{[r.variant, r.sku ? `SKU ${r.sku}` : null].filter(Boolean).join(" · ")}</s-text>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{r.out}</s-table-cell>
                  <s-table-cell>{r.back ? r.back : <s-badge tone="critical">Still out</s-badge>}</s-table-cell>
                  <s-table-cell>{r.duration ?? "—"}</s-table-cell>
                  <s-table-cell>{r.current === null ? "—" : String(r.current)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}
