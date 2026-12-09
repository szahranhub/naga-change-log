import { useEffect, useRef, useState } from "react";
import { useLoaderData, useNavigation, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ, SUMMARY_PERIODS, filterOptions, parseFilters, personSummary, queryLog, type SummaryPeriod } from "../lib/query.server";
import { Bars } from "../components/Bars";
import { CATEGORIES, PAGE_SIZE } from "../lib/categories";
import { getSettings } from "../lib/settings.server";
import { shopState } from "../lib/store.server";
import { describeRow, formatValue, actorTone } from "../lib/format";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const settings = await getSettings(session.shop);
  const f = { ...parseFilters(new URL(request.url)), hidden: settings.hiddenActors };
  const asked = new URL(request.url).searchParams.get("sum") ?? "";
  const period: SummaryPeriod = asked in SUMMARY_PERIODS ? (asked as SummaryPeriod) : "7d";
  const [{ rows, hasNext }, opts, state, summary] = await Promise.all([
    queryLog(session.shop, f),
    filterOptions(session.shop),
    shopState(session.shop),
    f.actor ? personSummary(session.shop, f.actor, period) : Promise.resolve(null),
  ]);
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: SHOP_TZ, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  return {
    filters: f,
    period,
    summary: summary && {
      ...summary,
      lastLabel: summary.totals.last ? fmt.format(new Date(summary.totals.last)) : "—",
    },
    hasNext,
    actors: opts.actors,
    hiddenCount: settings.hiddenActors.length,
    importing: state ? !state.snapshot_done || !state.backfill_done : true,
    rows: rows.map((r) => ({
      id: r.id,
      when: fmt.format(new Date(r.occurred_at)),
      category: r.category,
      categoryLabel: CATEGORIES[r.category] ?? r.category,
      ...describeRow(r),
      before: formatValue(r.category, r.old_value),
      after: formatValue(r.category, r.new_value),
      delta: r.delta === null ? null : Number(r.delta),
      actorName: r.actor_name,
      actorType: r.actor_type,
    })),
  };
}

export default function ChangeLog() {
  const { rows, hasNext, filters, actors, importing, hiddenCount, summary, period } = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const nav = useNavigation();
  const [q, setQ] = useState(filters.q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => setQ(filters.q), [filters.q]);

  function update(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!("page" in changes)) next.delete("page");
    setParams(next);
  }

  function onSearch(value: string) {
    setQ(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => update({ q: value || null }), 400);
  }

  async function exportCsv() {
    setExporting(true);
    try {
      const res = await fetch(`/app/export?${params.toString()}`);
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `naga-homme-change-log-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      shopify.toast.show("CSV downloaded");
    } catch {
      shopify.toast.show("Export failed, please try again", { isError: true });
    } finally {
      setExporting(false);
    }
  }

  const cat = filters.cats[0] ?? "";
  const hasFilters = Boolean(filters.q || filters.cats.length || filters.actor || filters.from || filters.to);

  return (
    <s-page heading="Change log" inlineSize="large">
      <s-button slot="primary-action" onClick={exportCsv} loading={exporting}>Export CSV</s-button>
      <s-button slot="secondary-actions" href="/app/help#log">How to read the log</s-button>

      {importing && (
        <s-banner tone="info" heading="Import in progress">
          Older entries keep appearing while the import runs. You can follow and control it on the Home page.
        </s-banner>
      )}

      {summary && filters.actor && (
        <s-section heading={`Summary: ${filters.actor}`}>
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-200">
              {([["24h", "Last 24 hours"], ["7d", "Last 7 days"], ["30d", "Last 30 days"]] as const).map(([k, label]) => (
                <s-button key={k} variant={period === k ? "primary" : "secondary"} onClick={() => update({ sum: k })}>{label}</s-button>
              ))}
            </s-stack>
            {summary.totals.total === 0 ? (
              <s-paragraph color="subdued">No changes by {filters.actor} in this period.</s-paragraph>
            ) : (
              <>
                <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="small">
                  <s-box padding="base" borderWidth="base" borderRadius="base">
                    <s-text color="subdued">Changes</s-text><s-heading>{summary.totals.total.toLocaleString("en")}</s-heading>
                  </s-box>
                  <s-box padding="base" borderWidth="base" borderRadius="base">
                    <s-text color="subdued">Items touched</s-text><s-heading>{summary.totals.items.toLocaleString("en")}</s-heading>
                  </s-box>
                  <s-box padding="base" borderWidth="base" borderRadius="base">
                    <s-text color="subdued">Last change</s-text><s-heading>{summary.lastLabel}</s-heading>
                  </s-box>
                </s-grid>
                <s-grid gridTemplateColumns="repeat(auto-fit, minmax(320px, 1fr))" gap="base">
                  <s-stack gap="small">
                    <s-heading>What was done</s-heading>
                    <s-table>
                      <s-table-header-row>
                        <s-table-header listSlot="primary">Type</s-table-header>
                        <s-table-header format="numeric">Changes</s-table-header>
                        <s-table-header>Breakdown</s-table-header>
                      </s-table-header-row>
                      <s-table-body>
                        {summary.byCategory.map((c) => {
                          const net = c.up_sum + c.down_sum;
                          const detail = c.category === "inventory"
                            ? `${c.up_n} increased (+${c.up_sum}), ${c.down_n} decreased (${c.down_sum}), net ${net > 0 ? "+" : ""}${net} units`
                            : c.category === "price" || c.category === "compare_at_price"
                              ? `${c.up_n} raised, ${c.down_n} lowered`
                              : "";
                          return (
                            <s-table-row key={c.category}>
                              <s-table-cell><s-link onClick={() => update({ cat: c.category })}>{CATEGORIES[c.category] ?? c.category}</s-link></s-table-cell>
                              <s-table-cell>{c.n.toLocaleString("en")}</s-table-cell>
                              <s-table-cell>{detail}</s-table-cell>
                            </s-table-row>
                          );
                        })}
                      </s-table-body>
                    </s-table>
                    {summary.top.length > 0 && (
                      <>
                        <s-heading>Most changed items</s-heading>
                        <s-stack gap="small-200">
                          {summary.top.map((t) => (
                            <s-stack key={String(t.id)} direction="inline" justifyContent="space-between">
                              <s-link onClick={() => update({ q: t.title ?? null })}>{t.title ?? `Item ${t.id}`}</s-link>
                              <s-text>{t.n}</s-text>
                            </s-stack>
                          ))}
                        </s-stack>
                      </>
                    )}
                  </s-stack>
                  <s-stack gap="small">
                    <s-heading>{period === "24h" ? "By hour" : "By day"}</s-heading>
                    <Bars values={summary.timeline.map((t) => t.n)} labels={summary.timeline.map((t) => t.label)} label="Changes over time" />
                  </s-stack>
                </s-grid>
              </>
            )}
          </s-stack>
        </s-section>
      )}

      <s-section padding="none">
        <s-table
          paginate
          loading={nav.state === "loading"}
          hasPreviousPage={filters.page > 1}
          hasNextPage={hasNext}
          onPreviousPage={() => update({ page: String(filters.page - 1) })}
          onNextPage={() => update({ page: String(filters.page + 1) })}
        >
          <s-query-container slot="filters">
            <s-stack gap="small">
              <s-search-field
                label="Search"
                labelAccessibilityVisibility="exclusive"
                placeholder="Search product, SKU, value or person"
                value={q}
                onInput={(e) => onSearch(e.currentTarget.value)}
              />
              <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="small">
                <s-select label="Type of change" onChange={(e) => update({ cat: e.currentTarget.value || null })}>
                  <s-option value="" selected={!cat}>All changes</s-option>
                  {Object.entries(CATEGORIES).map(([k, v]) => (
                    <s-option key={k} value={k} selected={cat === k}>{v}</s-option>
                  ))}
                </s-select>
                <s-select label="Who" onChange={(e) => update({ who: e.currentTarget.value || null })}>
                  <s-option value="" selected={!filters.actor}>Everyone</s-option>
                  {actors.map((a) => (
                    <s-option key={a.name} value={a.name} selected={filters.actor === a.name}>{`${a.name} (${a.n.toLocaleString("en")})`}</s-option>
                  ))}
                </s-select>
                <s-date-field label="From" value={filters.from} onChange={(e) => update({ from: e.currentTarget.value || null })} />
                <s-date-field label="To" value={filters.to} onChange={(e) => update({ to: e.currentTarget.value || null })} />
              </s-grid>
              {(hasFilters || hiddenCount > 0) && (
                <s-stack direction="inline" gap="small" alignItems="center">
                  {filters.q && <s-clickable-chip removable onRemove={() => update({ q: null })}>{`Search: ${filters.q}`}</s-clickable-chip>}
                  {cat && <s-clickable-chip removable onRemove={() => update({ cat: null })}>{CATEGORIES[cat]}</s-clickable-chip>}
                  {filters.actor && <s-clickable-chip removable onRemove={() => update({ who: null })}>{`Who: ${filters.actor}`}</s-clickable-chip>}
                  {filters.from && <s-clickable-chip removable onRemove={() => update({ from: null })}>{`From ${filters.from}`}</s-clickable-chip>}
                  {filters.to && <s-clickable-chip removable onRemove={() => update({ to: null })}>{`To ${filters.to}`}</s-clickable-chip>}
                  {hasFilters && <s-button variant="tertiary" onClick={() => setParams(new URLSearchParams())}>Clear all</s-button>}
                  {hiddenCount > 0 && !filters.actor && (
                    <s-button variant="tertiary" onClick={() => update({ all: filters.showHidden ? null : "1" })}>
                      {filters.showHidden ? "Hide sources hidden in Settings" : `Show ${hiddenCount} hidden source${hiddenCount === 1 ? "" : "s"}`}
                    </s-button>
                  )}
                </s-stack>
              )}
            </s-stack>
          </s-query-container>

          <s-table-header-row>
            <s-table-header listSlot="secondary">When</s-table-header>
            <s-table-header listSlot="primary">Item</s-table-header>
            <s-table-header listSlot="inline">Change</s-table-header>
            <s-table-header listSlot="labeled">Before</s-table-header>
            <s-table-header listSlot="labeled">After</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">Difference</s-table-header>
            <s-table-header listSlot="labeled">Who</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {rows.map((r) => (
              <s-table-row key={r.id} clickDelegate={`entry-${r.id}`}>
                <s-table-cell><s-text color="subdued">{r.when}</s-text></s-table-cell>
                <s-table-cell>
                  <s-stack gap="none">
                    <s-link id={`entry-${r.id}`} href={`/app/log/${r.id}`}>{r.title}</s-link>
                    {r.subtitle && <s-text color="subdued">{r.subtitle}</s-text>}
                  </s-stack>
                </s-table-cell>
                <s-table-cell>
                  <s-stack gap="none">
                    <s-badge>{r.categoryLabel}</s-badge>
                    <s-text>{r.what}</s-text>
                  </s-stack>
                </s-table-cell>
                <s-table-cell>{r.before ?? "—"}</s-table-cell>
                <s-table-cell>{r.after ?? "—"}</s-table-cell>
                <s-table-cell>
                  {r.delta === null ? "—" : (
                    <s-badge tone={r.delta > 0 ? "success" : "critical"}>{`${r.delta > 0 ? "+" : ""}${formatDelta(r.category, r.delta)}`}</s-badge>
                  )}
                </s-table-cell>
                <s-table-cell>
                  <s-badge tone={actorTone(r.actorType)}>{r.actorName}</s-badge>
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {rows.length === 0 && (
          <s-box padding="large">
            <s-stack gap="small" alignItems="center">
              <s-heading>{hasFilters ? "No matching changes" : "No changes yet"}</s-heading>
              <s-paragraph color="subdued">
                {hasFilters
                  ? "Try a wider date range, another type of change, or clear the filters."
                  : importing
                    ? "Start or continue the import from the Home page to fill the log with your store's history."
                    : "New changes appear here within seconds of being made."}
              </s-paragraph>
              {hasFilters && <s-button onClick={() => setParams(new URLSearchParams())}>Clear filters</s-button>}
            </s-stack>
          </s-box>
        )}
      </s-section>
      <s-paragraph color="subdued">{`${PAGE_SIZE} changes per page, newest first. Times are Cairo time. Click a row for full details.`}</s-paragraph>
    </s-page>
  );
}

function formatDelta(category: string, d: number) {
  const n = Math.round(d * 100) / 100;
  return ["price", "compare_at_price", "cost"].includes(category) ? `EGP ${n.toLocaleString("en")}` : n.toLocaleString("en");
}
