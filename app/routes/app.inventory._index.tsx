import { useEffect, useRef, useState } from "react";
import { useLoaderData, useNavigation, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ } from "../lib/query.server";
import { daysAgo, movementSummary, movements, todayInShop, trackingStart } from "../lib/inventory.server";
import { REASONS } from "../lib/reasons";
import { getSettings } from "../lib/settings.server";
import { DateRange, InventoryTabs } from "../components/InventoryTabs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const p = new URL(request.url).searchParams;
  const from = DATE.test(p.get("from") ?? "") ? p.get("from")! : daysAgo(6);
  const to = DATE.test(p.get("to") ?? "") ? p.get("to")! : todayInShop();
  const reason = p.get("reason") && (p.get("reason")! in REASONS) ? p.get("reason")! : "";
  const q = (p.get("q") ?? "").slice(0, 100);
  const page = Math.max(1, Number(p.get("page")) || 1);
  const settings = await getSettings(shop);
  const [summary, list, alerts, since] = await Promise.all([
    movementSummary(shop, from, to),
    movements(shop, { from, to, reason: reason || undefined, q, limit: 50, offset: (page - 1) * 50 }),
    movements(shop, { from: daysAgo(29), to: todayInShop(), reason: "unexplained_drop", minUnits: settings.unexplainedMinUnits, limit: 999 }),
    trackingStart(shop),
  ]);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return {
    from, to, reason, q, page,
    trackingSince: since ? new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, dateStyle: "medium", timeStyle: "short" }).format(since) : null,
    alertCount: alerts.rows.length,
    summary,
    hasNext: list.hasNext,
    rows: list.rows.map((r) => ({
      id: r.id, when: fmt.format(new Date(r.occurred_at)), reason: r.reason, title: r.resource_title ?? "Item",
      sub: [r.variant_title, r.sku ? `SKU ${r.sku}` : null, r.location].filter(Boolean).join(" · "),
      before: r.old_value, after: r.new_value, delta: r.delta === null ? null : Number(r.delta), who: r.actor_name,
    })),
  };
}

export default function Movements() {
  const d = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const nav = useNavigation();
  const [q, setQ] = useState(d.q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setQ(d.q), [d.q]);

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    if (!("page" in changes)) next.delete("page");
    setParams(next);
  };
  const byReason = Object.fromEntries(d.summary.map((s) => [s.reason, s]));
  const cards = ["sale", "return", "correction", "app", "unexplained"] as const;

  return (
    <s-page heading="Inventory" inlineSize="large">
      <s-button slot="secondary-actions" href="/app/help#inventory">How stock reasons work</s-button>
      <InventoryTabs current="/app/inventory" alerts={d.alertCount} />

      {d.trackingSince && (
        <s-paragraph color="subdued">{`Stock movements are tracked from ${d.trackingSince}. Shopify doesn't keep earlier stock history for apps.`}</s-paragraph>
      )}

      <s-section heading="Why stock moved">
        <s-stack gap="base">
          <DateRange from={d.from} to={d.to} onChange={(from, to) => update({ from, to })} />
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(170px, 1fr))" gap="base">
            {cards.map((k) => {
              const s = byReason[k];
              const units = s ? s.down + s.up : 0;
              return (
                <s-clickable key={k} onClick={() => update({ reason: d.reason === k ? null : k })} border="base" borderRadius="base" padding="base"
                  background={d.reason === k ? "subdued" : "base"}>
                  <s-stack gap="small-200">
                    <s-badge tone={REASONS[k].tone}>{REASONS[k].label}</s-badge>
                    <s-heading>{`${units > 0 ? "+" : ""}${units.toLocaleString("en")} units`}</s-heading>
                    <s-text color="subdued">{`${(s?.n ?? 0).toLocaleString("en")} movement${s?.n === 1 ? "" : "s"}`}</s-text>
                  </s-stack>
                </s-clickable>
              );
            })}
          </s-grid>
        </s-stack>
      </s-section>

      <s-section padding="none">
        <s-table paginate loading={nav.state === "loading"} hasPreviousPage={d.page > 1} hasNextPage={d.hasNext}
          onPreviousPage={() => update({ page: String(d.page - 1) })} onNextPage={() => update({ page: String(d.page + 1) })}>
          <s-query-container slot="filters">
            <s-stack direction="inline" gap="small" alignItems="end">
              <s-box inlineSize="320px">
                <s-search-field label="Search" labelAccessibilityVisibility="exclusive" placeholder="Product, SKU or order" value={q}
                  onInput={(e) => { const v = e.currentTarget.value; setQ(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => update({ q: v || null }), 400); }} />
              </s-box>
              {d.reason && <s-clickable-chip removable onRemove={() => update({ reason: null })}>{REASONS[d.reason].label}</s-clickable-chip>}
            </s-stack>
          </s-query-container>
          <s-table-header-row>
            <s-table-header listSlot="secondary">When</s-table-header>
            <s-table-header listSlot="primary">Item</s-table-header>
            <s-table-header listSlot="inline">Reason</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">Before</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">After</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">Change</s-table-header>
            <s-table-header listSlot="labeled">Source</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {d.rows.map((r) => (
              <s-table-row key={r.id} clickDelegate={`mv-${r.id}`}>
                <s-table-cell><s-text color="subdued">{r.when}</s-text></s-table-cell>
                <s-table-cell>
                  <s-stack gap="none">
                    <s-link id={`mv-${r.id}`} href={`/app/log/${r.id}`}>{r.title}</s-link>
                    {r.sub && <s-text color="subdued">{r.sub}</s-text>}
                  </s-stack>
                </s-table-cell>
                <s-table-cell><s-badge tone={REASONS[r.reason]?.tone ?? "neutral"}>{REASONS[r.reason]?.label ?? r.reason}</s-badge></s-table-cell>
                <s-table-cell>{r.before ?? "—"}</s-table-cell>
                <s-table-cell>{r.after ?? "—"}</s-table-cell>
                <s-table-cell>{r.delta === null ? "—" : <s-text tone={r.delta < 0 ? "critical" : "success"}>{`${r.delta > 0 ? "+" : ""}${r.delta}`}</s-text>}</s-table-cell>
                <s-table-cell>{r.who}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {d.rows.length === 0 && (
          <s-box padding="large"><s-paragraph color="subdued">No stock movements in this period.</s-paragraph></s-box>
        )}
      </s-section>
    </s-page>
  );
}
