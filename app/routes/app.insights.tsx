import { useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { CATEGORIES } from "../lib/categories";
import { actorTone } from "../lib/format";
import { insights } from "../lib/insights.server";
import { SHOP_TZ } from "../lib/query.server";

const RANGES = [7, 30, 90];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const asked = Number(new URL(request.url).searchParams.get("days"));
  const days = RANGES.includes(asked) ? asked : 30;
  const data = await insights(session.shop, days);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return {
    days, ...data,
    people: data.people.map((p) => ({ ...p, last: p.last ? fmt.format(new Date(p.last)) : "" })),
  };
}

function Bars({ values, labels, label }: { values: number[]; labels: string[]; label: string }) {
  const max = Math.max(1, ...values);
  const w = 420 / values.length;
  return (
    <svg viewBox="0 0 420 150" width="100%" role="img" aria-label={label}>
      {values.map((n, i) => {
        const h = Math.round((n / max) * 110);
        return (
          <g key={i}>
            <title>{`${labels[i]}: ${n} changes`}</title>
            <rect x={i * w + w * 0.15} y={120 - h} width={w * 0.7} height={Math.max(h, 1)} rx={3} fill="#C9A46A" />
            <text x={i * w + w / 2} y={140} fontSize="9" textAnchor="middle" fill="#616161">{labels[i]}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <s-box padding="base" borderWidth="base" borderRadius="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value}</s-heading>
        {note && <s-text color="subdued">{note}</s-text>}
      </s-stack>
    </s-box>
  );
}

export default function Insights() {
  const d = useLoaderData<typeof loader>();
  const [, setParams] = useSearchParams();
  const t = d.totals;
  const pct = (n: number) => (t.total ? `${Math.round((n / t.total) * 100)}% of all changes` : undefined);
  const hourLabels = Array.from({ length: 24 }, (_, h) => (h % 3 === 0 ? String(h).padStart(2, "0") : ""));
  const maxSource = Math.max(1, ...d.sources.map((s) => s.n));
  const maxPerson = Math.max(1, ...d.people.map((p) => p.total));

  return (
    <s-page heading="Insights" inlineSize="large">
      <s-select slot="secondary-actions" label="Period" labelAccessibilityVisibility="exclusive"
        onChange={(e) => setParams({ days: e.currentTarget.value })}>
        {RANGES.map((r) => <s-option key={r} value={String(r)} selected={d.days === r}>{`Last ${r} days`}</s-option>)}
      </s-select>

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(190px, 1fr))" gap="base">
        <Stat label="Total changes" value={t.total.toLocaleString("en")} />
        <Stat label="Made by a named person" value={t.named.toLocaleString("en")} note={pct(t.named)} />
        <Stat label="Staff, name not shown by Shopify" value={t.unnamed_staff.toLocaleString("en")} note={pct(t.unnamed_staff)} />
        <Stat label="Apps and automations" value={t.apps.toLocaleString("en")} note={pct(t.apps)} />
        <Stat label="Orders, refunds, cancellations" value={t.orders.toLocaleString("en")} note={pct(t.orders)} />
      </s-grid>

      <s-section heading="Changes by person" padding="none">
        {d.people.length === 0 ? (
          <s-box padding="base">
            <s-paragraph color="subdued">
              No named people in this period yet. Names appear for edits made in this app's editor, and as "Likely" when the
              product or collection card is pinned and the page was open during the change.
            </s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Person</s-table-header>
              <s-table-header format="numeric">Changes</s-table-header>
              <s-table-header format="numeric">Confirmed</s-table-header>
              <s-table-header format="numeric">Likely</s-table-header>
              <s-table-header>Mostly</s-table-header>
              <s-table-header>Last change</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {d.people.map((p) => {
                const top = Object.entries(p.byCategory).sort((a, b) => b[1] - a[1]).slice(0, 3)
                  .map(([c, n]) => `${CATEGORIES[c] ?? c} ${n}`).join(" · ");
                return (
                  <s-table-row key={p.name}>
                    <s-table-cell><s-link href={`/app/log?who=${encodeURIComponent(p.name)}`}>{p.name}</s-link></s-table-cell>
                    <s-table-cell>
                      <svg width="120" height="8" aria-hidden="true"><rect width={Math.max(4, (p.total / maxPerson) * 120)} height="8" rx="4" fill="#C9A46A" /></svg>{" "}
                      {p.total.toLocaleString("en")}
                    </s-table-cell>
                    <s-table-cell>{p.confirmed.toLocaleString("en")}</s-table-cell>
                    <s-table-cell>{p.likely.toLocaleString("en")}</s-table-cell>
                    <s-table-cell>{top}</s-table-cell>
                    <s-table-cell>{p.last}</s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
        <s-box padding="base">
          <s-text color="subdued">
            Confirmed means the edit was made in this app's editor. Likely means the person had that product or collection open
            when Shopify reported the change. {d.shared > 0 ? `${d.shared.toLocaleString("en")} more changes were made while two or more people had the page open, so they can't be credited to one person. ` : ""}
            Shopify does not tell apps the staff name on this plan.
          </s-text>
        </s-box>
      </s-section>

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(320px, 1fr))" gap="base">
        <s-section heading="When people make changes (hour of day)">
          <Bars values={d.hourly} labels={hourLabels} label="Changes by hour of day" />
          <s-text color="subdued">Staff and unattributed changes only, in shop time.</s-text>
        </s-section>
        <s-section heading="Busiest days of the week">
          <Bars values={d.weekly} labels={WEEKDAYS} label="Changes by day of week" />
        </s-section>
      </s-grid>

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(320px, 1fr))" gap="base">
        <s-section heading="All sources">
          <s-stack gap="small">
            {d.sources.map((s) => (
              <s-stack key={s.name} gap="small-200">
                <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                  <s-link href={`/app/log?who=${encodeURIComponent(s.name)}`}>{s.name}</s-link>
                  <s-badge tone={actorTone(s.type)}>{s.n.toLocaleString("en")}</s-badge>
                </s-stack>
                <svg width="100%" height="4" aria-hidden="true"><rect width={`${Math.max(1, (s.n / maxSource) * 100)}%`} height="4" rx="2" fill="#C9A46A" /></svg>
              </s-stack>
            ))}
          </s-stack>
        </s-section>
        <s-section heading="By type of change">
          <s-stack gap="small">
            {d.byCategory.map((c) => (
              <s-stack key={c.category} direction="inline" justifyContent="space-between" alignItems="center">
                <s-link href={`/app/log?cat=${c.category}`}>{CATEGORIES[c.category] ?? c.category}</s-link>
                <s-text>{c.n.toLocaleString("en")}</s-text>
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      </s-grid>

      <s-section heading="Most changed products" padding="none">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Product</s-table-header>
            <s-table-header format="numeric">Changes</s-table-header>
            <s-table-header format="numeric">Different sources</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {d.topProducts.map((p) => (
              <s-table-row key={String(p.id)}>
                <s-table-cell>{p.id ? <s-link href={`/app/log?q=${encodeURIComponent(p.title ?? "")}`}>{p.title ?? `Product ${p.id}`}</s-link> : (p.title ?? "—")}</s-table-cell>
                <s-table-cell>{p.n.toLocaleString("en")}</s-table-cell>
                <s-table-cell>{p.people}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </s-section>
    </s-page>
  );
}
