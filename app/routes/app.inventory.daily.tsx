import { useLoaderData, useNavigation, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ } from "../lib/query.server";
import { dailyReport, daysAgo, movements, todayInShop, trackingStart } from "../lib/inventory.server";
import { getSettings } from "../lib/settings.server";
import { InventoryTabs, downloadCsv } from "../components/InventoryTabs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const p = new URL(request.url).searchParams;
  const date = DATE.test(p.get("date") ?? "") ? p.get("date")! : todayInShop();
  const all = p.get("all") === "1";
  const { unexplainedMinUnits } = await getSettings(session.shop);
  const [rows, since, alerts] = await Promise.all([
    dailyReport(session.shop, date, all),
    trackingStart(session.shop),
    movements(session.shop, { from: daysAgo(29), to: todayInShop(), reason: "unexplained_drop", minUnits: unexplainedMinUnits, limit: 999 }),
  ]);
  const sinceDay = since ? new Intl.DateTimeFormat("en-CA", { timeZone: SHOP_TZ }).format(since) : null;
  const totals = rows.reduce(
    (t, r) => ({
      opening: t.opening + r.opening, sold: t.sold + r.sold, returned: t.returned + r.returned,
      corrected: t.corrected + r.corrected, app: t.app + r.app, unexplained: t.unexplained + r.unexplained, closing: t.closing + r.closing,
    }),
    { opening: 0, sold: 0, returned: 0, corrected: 0, app: 0, unexplained: 0, closing: 0 },
  );
  return {
    date, all, rows, totals, alertCount: alerts.rows.length,
    beforeTracking: Boolean(sinceDay && date < sinceDay),
    partialDay: Boolean(sinceDay && date === sinceDay),
    sinceDay,
    isToday: date === todayInShop(),
  };
}

const n = (v: number) => v.toLocaleString("en");
const signed = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : ""}${n(v)}`);

export default function Daily() {
  const d = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const nav = useNavigation();
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    setParams(next);
  };
  const t = d.totals;

  return (
    <s-page heading="Inventory" inlineSize="large">
      <s-button
        slot="secondary-actions"
        disabled={!d.rows.length}
        onClick={() => downloadCsv(`daily-stock-report-${d.date}.csv`,
          ["Product", "Opening", "Sold", "Refunds / restocks", "Staff corrections", "App adjustments", "Unexplained", "Closing"],
          d.rows.map((r) => [r.title, r.opening, r.sold, r.returned, r.corrected, r.app, r.unexplained, r.closing]))}
      >
        Export CSV
      </s-button>
      <InventoryTabs current="/app/inventory/daily" alerts={d.alertCount} />

      <s-section>
        <s-stack gap="base">
          <s-stack direction="inline" gap="base" alignItems="end">
            <s-box inlineSize="220px">
              <s-date-field label="Day" value={d.date} onChange={(e) => update({ date: e.currentTarget.value || null })} />
            </s-box>
            <s-checkbox label="Include products with no movement" checked={d.all} onChange={(e) => update({ all: e.currentTarget.checked ? "1" : null })} />
          </s-stack>
          {d.beforeTracking && (
            <s-banner tone="warning">{`Stock tracking started on ${d.sinceDay}. Days before that show today's figures without movements.`}</s-banner>
          )}
          {d.partialDay && <s-banner tone="info">Stock tracking started part-way through this day, so earlier movements that day aren't included.</s-banner>}
          {d.isToday && <s-paragraph color="subdued">Today so far. Closing stock is the current stock.</s-paragraph>}
        </s-stack>
      </s-section>

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
        <Total label="Opening stock" value={n(t.opening)} />
        <Total label="Units sold" value={n(t.sold)} />
        <Total label="Refunds / restocks" value={signed(t.returned)} />
        <Total label="Adjustments" value={signed(t.corrected + t.app)} note={`Staff ${signed(t.corrected)} · Apps ${signed(t.app)}`} />
        <Total label="Unexplained" value={signed(t.unexplained)} tone={t.unexplained < 0 ? "critical" : undefined} />
        <Total label="Closing stock" value={n(t.closing)} />
      </s-grid>

      <s-section padding="none">
        {d.rows.length === 0 ? (
          <s-box padding="large"><s-paragraph color="subdued">No stock moved on this day.</s-paragraph></s-box>
        ) : (
          <s-table loading={nav.state === "loading"}>
            <s-table-header-row>
              <s-table-header listSlot="primary">Product</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Opening</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Sold</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Refunds / restocks</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Adjustments</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Unexplained</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Closing</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {d.rows.map((r) => (
                <s-table-row key={r.product_id}>
                  <s-table-cell><s-link href={`/app/inventory?q=${encodeURIComponent(r.title)}&from=${d.date}&to=${d.date}`}>{r.title}</s-link></s-table-cell>
                  <s-table-cell>{n(r.opening)}</s-table-cell>
                  <s-table-cell>{n(r.sold)}</s-table-cell>
                  <s-table-cell>{signed(r.returned)}</s-table-cell>
                  <s-table-cell>{signed(r.corrected + r.app)}</s-table-cell>
                  <s-table-cell>{r.unexplained < 0 ? <s-text tone="critical">{signed(r.unexplained)}</s-text> : signed(r.unexplained)}</s-table-cell>
                  <s-table-cell><s-text type="strong">{n(r.closing)}</s-text></s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-paragraph color="subdued">Totals across all locations. Click a product to see its individual movements that day.</s-paragraph>
    </s-page>
  );
}

function Total({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "critical" }) {
  return (
    <s-box border="base" borderRadius="base" padding="base" background="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{tone ? <s-text tone={tone}>{value}</s-text> : value}</s-heading>
        {note && <s-text color="subdued">{note}</s-text>}
      </s-stack>
    </s-box>
  );
}
