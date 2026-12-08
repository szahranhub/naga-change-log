import { useEffect, useRef, useState } from "react";
import { useLoaderData, useNavigation, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ, filterOptions, parseFilters, queryLog } from "../lib/query.server";
import { CATEGORIES, PAGE_SIZE } from "../lib/categories";
import { shopState } from "../lib/store.server";
import { describeRow, formatValue, actorTone } from "../lib/format";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const f = parseFilters(new URL(request.url));
  const [{ rows, hasNext }, opts, state] = await Promise.all([
    queryLog(session.shop, f),
    filterOptions(session.shop),
    shopState(session.shop),
  ]);
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: SHOP_TZ, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  return {
    filters: f,
    hasNext,
    actors: opts.actors,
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
      actorEmail: r.actor_email,
      productId: r.product_id,
      location: r.location,
    })),
  };
}

export default function ChangeLog() {
  const { rows, hasNext, filters, actors, importing } = useLoaderData<typeof loader>();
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
      <s-button slot="secondary-actions" onClick={exportCsv} loading={exporting}>Export CSV</s-button>

      {importing && (
        <s-banner tone="info" heading="Importing history">
          The app is still recording the current catalogue and importing the last year of store activity. Older entries
          will keep appearing over the next few hours. Progress is on the Sync status page.
        </s-banner>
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
              <s-grid gridTemplateColumns="repeat(4, minmax(0, 1fr))" gap="small">
                <s-select label="Type of change" value={cat} onChange={(e) => update({ cat: e.currentTarget.value || null })}>
                  <s-option value="">All changes</s-option>
                  {Object.entries(CATEGORIES).map(([k, v]) => (
                    <s-option key={k} value={k}>{v}</s-option>
                  ))}
                </s-select>
                <s-select label="Who" value={filters.actor} onChange={(e) => update({ who: e.currentTarget.value || null })}>
                  <s-option value="">Everyone</s-option>
                  {actors.map((a) => (
                    <s-option key={a.name} value={a.name}>{`${a.name} (${a.n})`}</s-option>
                  ))}
                </s-select>
                <s-date-field label="From" value={filters.from} onChange={(e) => update({ from: e.currentTarget.value || null })} />
                <s-date-field label="To" value={filters.to} onChange={(e) => update({ to: e.currentTarget.value || null })} />
              </s-grid>
              {hasFilters && (
                <s-stack direction="inline" gap="small">
                  {filters.q && <s-clickable-chip removable onRemove={() => update({ q: null })}>{`Search: ${filters.q}`}</s-clickable-chip>}
                  {cat && <s-clickable-chip removable onRemove={() => update({ cat: null })}>{CATEGORIES[cat]}</s-clickable-chip>}
                  {filters.actor && <s-clickable-chip removable onRemove={() => update({ who: null })}>{`Who: ${filters.actor}`}</s-clickable-chip>}
                  {filters.from && <s-clickable-chip removable onRemove={() => update({ from: null })}>{`From ${filters.from}`}</s-clickable-chip>}
                  {filters.to && <s-clickable-chip removable onRemove={() => update({ to: null })}>{`To ${filters.to}`}</s-clickable-chip>}
                  <s-button variant="tertiary" onClick={() => setParams(new URLSearchParams())}>Clear all</s-button>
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
              <s-table-row key={r.id}>
                <s-table-cell><s-text color="subdued">{r.when}</s-text></s-table-cell>
                <s-table-cell>
                  <s-stack gap="none">
                    {r.productId ? (
                      <s-link href={`shopify://admin/products/${r.productId}`} target="_blank">{r.title}</s-link>
                    ) : (
                      <s-text type="strong">{r.title}</s-text>
                    )}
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
            <s-paragraph color="subdued">
              {hasFilters ? "No changes match these filters." : "No changes recorded yet. New changes appear here within seconds."}
            </s-paragraph>
          </s-box>
        )}
      </s-section>
      <s-paragraph color="subdued">{`Showing up to ${PAGE_SIZE} changes per page, newest first. Times are Cairo time.`}</s-paragraph>
    </s-page>
  );
}

function formatDelta(category: string, d: number) {
  const n = Math.round(d * 100) / 100;
  return ["price", "compare_at_price", "cost"].includes(category) ? `EGP ${n.toLocaleString("en")}` : n.toLocaleString("en");
}
