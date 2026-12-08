import { useEffect, useRef, useState } from "react";
import { useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ } from "../lib/query.server";
import { recentlyRepriced, searchProducts } from "../lib/prices.server";

const money = (v: string | null) => (v === null ? "—" : `EGP ${Number(v).toLocaleString("en")}`);
const range = (a: string | null, b: string | null) => (a === b ? money(a) : `${money(a)} – ${money(b)}`);

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  if (q) {
    const found = await searchProducts(session.shop, q);
    return { q, recent: [], found: found.map((r) => ({ id: r.product_id, title: r.title, price: range(r.min_price, r.max_price), onSale: r.on_sale })) };
  }
  const recent = await recentlyRepriced(session.shop, 30);
  return {
    q, found: [],
    recent: recent.map((r) => ({ id: r.product_id, title: r.title, changes: r.changes, last: fmt.format(new Date(r.last_at)), price: range(r.min_price, r.max_price) })),
  };
}

export default function Prices() {
  const d = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(d.q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setQ(d.q), [d.q]);
  const onSearch = (v: string) => {
    setQ(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (v) next.set("q", v);
      else next.delete("q");
      setParams(next);
    }, 400);
  };

  return (
    <s-page heading="Prices" inlineSize="large">
      <s-button slot="secondary-actions" href="/app/log?cat=price">All price changes</s-button>
      <s-section>
        <s-search-field label="Find a product" placeholder="Product name or SKU" value={q} onInput={(e) => onSearch(e.currentTarget.value)} />
      </s-section>

      {d.q ? (
        <s-section heading={`Products matching "${d.q}"`} padding="none">
          {d.found.length === 0 ? (
            <s-box padding="base"><s-paragraph color="subdued">No products found.</s-paragraph></s-box>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Product</s-table-header>
                <s-table-header listSlot="labeled">Price now</s-table-header>
                <s-table-header listSlot="inline">Sale</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {d.found.map((p) => (
                  <s-table-row key={p.id} clickDelegate={`pf-${p.id}`}>
                    <s-table-cell><s-link id={`pf-${p.id}`} href={`/app/prices/${p.id}`}>{p.title}</s-link></s-table-cell>
                    <s-table-cell>{p.price}</s-table-cell>
                    <s-table-cell>{p.onSale ? <s-badge tone="success">On sale</s-badge> : "—"}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-section>
      ) : (
        <s-section heading="Recently repriced (30 days)" padding="none">
          {d.recent.length === 0 ? (
            <s-box padding="base">
              <s-paragraph color="subdued">No price changes yet. Search for any product above to see its price history as changes come in.</s-paragraph>
            </s-box>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Product</s-table-header>
                <s-table-header listSlot="labeled">Price now</s-table-header>
                <s-table-header listSlot="labeled" format="numeric">Changes</s-table-header>
                <s-table-header listSlot="secondary">Last change</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {d.recent.map((p) => (
                  <s-table-row key={p.id} clickDelegate={`pr-${p.id}`}>
                    <s-table-cell><s-link id={`pr-${p.id}`} href={`/app/prices/${p.id}`}>{p.title}</s-link></s-table-cell>
                    <s-table-cell>{p.price}</s-table-cell>
                    <s-table-cell>{String(p.changes)}</s-table-cell>
                    <s-table-cell><s-text color="subdued">{p.last}</s-text></s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-section>
      )}
    </s-page>
  );
}
