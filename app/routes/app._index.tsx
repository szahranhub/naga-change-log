import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { CATEGORIES } from "../lib/categories";
import { SHOP_TZ, queryLog, parseFilters } from "../lib/query.server";
import { homeStats, importState } from "../lib/stats.server";
import { getSettings } from "../lib/settings.server";
import { actorTone, describeRow, formatValue } from "../lib/format";
import { ImportPanel } from "../components/ImportPanel";
import { daysAgo, movements, todayInShop } from "../lib/inventory.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  const settings = await getSettings(shop);
  const [stats, state, recent, drops] = await Promise.all([
    homeStats(shop, settings.hiddenActors),
    importState(shop),
    queryLog(shop, { ...parseFilters(new URL("http://x/")), hidden: settings.hiddenActors }, 8, 0),
    movements(shop, { from: daysAgo(6), to: todayInShop(), reason: "unexplained_drop", minUnits: settings.unexplainedMinUnits, limit: 999 }),
  ]);
  let totalVariants: number | null = null;
  if (state && !state.snapshotDone) {
    const res = await admin.graphql(`{ productVariantsCount(limit: null) { count } }`);
    const json = (await res.json()) as { data?: { productVariantsCount?: { count: number } } };
    totalVariants = json.data?.productVariantsCount?.count ?? null;
  }
  const user = session.onlineAccessInfo?.associated_user;
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return {
    firstName: user?.first_name ?? null,
    drops: { count: drops.rows.length, units: drops.rows.reduce((n, r) => n - Number(r.delta ?? 0), 0) },
    stats,
    state,
    totalVariants,
    recent: recent.rows.map((r) => ({
      id: r.id, when: fmt.format(new Date(r.occurred_at)), ...describeRow(r),
      categoryLabel: CATEGORIES[r.category] ?? r.category,
      before: formatValue(r.category, r.old_value), after: formatValue(r.category, r.new_value),
      actorName: r.actor_name, actorType: r.actor_type,
    })),
  };
}

export default function Home() {
  const { firstName, stats, state, totalVariants, recent, drops } = useLoaderData<typeof loader>();
  const t = stats.totals;
  const max = Math.max(1, ...stats.daily.map((d) => d.n));

  return (
    <s-page heading={firstName ? `Welcome, ${firstName}` : "Home"} inlineSize="large">
      <s-button slot="primary-action" variant="primary" href="/app/log">View change log</s-button>
      <s-button slot="secondary-actions" href="/app/editor">Edit prices & stock</s-button>

      {state && !state.complete && (
        <s-section heading={state.started ? "Finishing setup" : "Set up your change log"}>
          <ImportPanel initial={state} totalVariants={totalVariants} />
        </s-section>
      )}

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
        <Stat label="Changes today" value={t.today.toLocaleString("en")} href="/app/log" />
        <Stat label="Last 7 days" value={t.week.toLocaleString("en")} href="/app/log" />
        <Stat label="Price changes (7 days)" value={t.price_week.toLocaleString("en")} href="/app/log?cat=price" />
        <Stat
          label="Stock adjustments (7 days)"
          value={t.stock_week.toLocaleString("en")}
          note={t.stock_week ? `Net ${t.stock_net_week > 0 ? "+" : ""}${t.stock_net_week.toLocaleString("en")} units` : undefined}
          href="/app/log?cat=inventory"
        />
        <Stat
          label="Unexplained stock drops (7 days)"
          value={drops.count.toLocaleString("en")}
          note={drops.count ? `${drops.units.toLocaleString("en")} units` : "None"}
          href="/app/inventory/alerts"
        />
        <Stat label="Status & visibility (7 days)" value={t.status_week.toLocaleString("en")} href="/app/log?cat=status" />
      </s-grid>

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(320px, 1fr))" gap="base">
        <s-section heading="Activity, last 14 days">
          {t.total === 0 ? (
            <s-paragraph color="subdued">No changes recorded yet.</s-paragraph>
          ) : (
            <svg viewBox="0 0 420 150" width="100%" role="img" aria-label="Changes per day for the last 14 days">
              {stats.daily.map((d, i) => {
                const h = Math.round((d.n / max) * 110);
                return (
                  <g key={d.label}>
                    <title>{`${d.label}: ${d.n} changes`}</title>
                    <rect x={i * 30 + 4} y={120 - h} width={22} height={Math.max(h, 1)} rx={3} fill="#C9A46A" />
                    {i % 2 === 0 && <text x={i * 30 + 15} y={140} fontSize="9" textAnchor="middle" fill="#616161">{d.label}</text>}
                  </g>
                );
              })}
            </svg>
          )}
        </s-section>

        <s-section heading="Who made changes (7 days)">
          <s-link href="/app/insights" slot="secondary-actions">More insights</s-link>
          {stats.topActors.length === 0 ? (
            <s-paragraph color="subdued">Nothing in the last 7 days.</s-paragraph>
          ) : (
            <s-stack gap="small">
              {stats.topActors.map((a) => (
                <s-stack key={a.name} direction="inline" justifyContent="space-between" alignItems="center">
                  <s-link href={`/app/log?who=${encodeURIComponent(a.name)}`}>{a.name}</s-link>
                  <s-badge tone={actorTone(a.type)}>{a.n.toLocaleString("en")}</s-badge>
                </s-stack>
              ))}
            </s-stack>
          )}
        </s-section>

        <s-section heading="By type (7 days)">
          {stats.byCategory.length === 0 ? (
            <s-paragraph color="subdued">Nothing in the last 7 days.</s-paragraph>
          ) : (
            <s-stack gap="small">
              {stats.byCategory.slice(0, 10).map((c) => (
                <s-stack key={c.category} direction="inline" justifyContent="space-between" alignItems="center">
                  <s-link href={`/app/log?cat=${c.category}`}>{CATEGORIES[c.category] ?? c.category}</s-link>
                  <s-text>{c.n.toLocaleString("en")}</s-text>
                </s-stack>
              ))}
            </s-stack>
          )}
        </s-section>
      </s-grid>

      <s-section heading="Latest changes" padding="none">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="secondary">When</s-table-header>
            <s-table-header listSlot="primary">Item</s-table-header>
            <s-table-header listSlot="inline">Change</s-table-header>
            <s-table-header listSlot="labeled">Before → After</s-table-header>
            <s-table-header listSlot="labeled">Who</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {recent.map((r) => (
              <s-table-row key={r.id} clickDelegate={`recent-${r.id}`}>
                <s-table-cell><s-text color="subdued">{r.when}</s-text></s-table-cell>
                <s-table-cell><s-link id={`recent-${r.id}`} href={`/app/log/${r.id}`}>{r.title}</s-link></s-table-cell>
                <s-table-cell>{r.what}</s-table-cell>
                <s-table-cell>{r.before || r.after ? `${r.before ?? "—"} → ${r.after ?? "—"}` : "—"}</s-table-cell>
                <s-table-cell><s-badge tone={actorTone(r.actorType)}>{r.actorName}</s-badge></s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {recent.length === 0 && (
          <s-box padding="base"><s-paragraph color="subdued">Changes appear here as soon as they happen in your store.</s-paragraph></s-box>
        )}
      </s-section>

      {state?.complete && (
        <s-box padding="small-200">
          <ImportPanel initial={state} totalVariants={null} autoSync compact />
        </s-box>
      )}
    </s-page>
  );
}

function Stat({ label, value, note, href }: { label: string; value: string; note?: string; href: string }) {
  return (
    <s-clickable href={href} border="base" borderRadius="base" padding="base" background="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value}</s-heading>
        {note && <s-text color="subdued">{note}</s-text>}
      </s-stack>
    </s-clickable>
  );
}
