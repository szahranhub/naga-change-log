import { useState } from "react";
import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ } from "../lib/query.server";
import { priceHistory } from "../lib/prices.server";
import { actorTone, formatValue } from "../lib/format";
import { PriceChart } from "../components/PriceChart";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const productId = Number(params.id);
  const h = await priceHistory(session.shop, productId);
  if (!h.title) throw new Response("Not found", { status: 404 });
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return {
    productId,
    title: h.title,
    trackedSince: new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, dateStyle: "medium" }).format(h.start),
    groups: h.groups,
    changes: h.changes.map((c) => ({
      ...c, when: fmt.format(c.t),
      before: formatValue("price", c.before), after: formatValue("price", c.after),
    })),
  };
}

export default function ProductPrices() {
  const d = useLoaderData<typeof loader>();
  const [g, setG] = useState(0);
  const group = d.groups[g] ?? d.groups[0];
  const current = group?.points[group.points.length - 1];
  const sales = group?.markers.filter((m) => m.kind === "start").length ?? 0;

  return (
    <s-page heading={d.title} inlineSize="large">
      <s-link slot="breadcrumb-actions" href="/app/prices">Prices</s-link>
      <s-button slot="secondary-actions" href={`shopify://admin/products/${d.productId}`} target="_blank">Open in Shopify</s-button>
      <s-button slot="secondary-actions" href={`/app/editor?q=${encodeURIComponent(d.title)}`}>Edit prices</s-button>

      <s-section heading="Price history">
        <s-stack gap="base">
          {d.groups.length > 1 && (
            <s-select label="Variants" onChange={(e) => setG(Number(e.currentTarget.value))}>
              {d.groups.map((x, i) => (
                <s-option key={i} value={String(i)} selected={i === g}>{`${x.label} (${x.variantCount})`}</s-option>
              ))}
            </s-select>
          )}
          {group && (
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="base">
              <Fact label="Price now" value={current?.price !== null && current?.price !== undefined ? `EGP ${current.price.toLocaleString("en")}` : "—"} />
              <Fact label="Compare-at now" value={current?.compare ? `EGP ${current.compare.toLocaleString("en")}` : "None"} />
              <Fact label="On sale" value={current && current.compare !== null && current.price !== null && current.compare > current.price
                ? `Yes, ${Math.round((1 - current.price / current.compare) * 100)}% off` : "No"} />
              <Fact label="Sales started" value={String(sales)} />
            </s-grid>
          )}
          {group && <PriceChart points={group.points} markers={group.markers} />}
          <s-paragraph color="subdued">{`Prices are tracked from ${d.trackedSince}. Hover a point or marker for details.`}</s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Price changes" padding="none">
        {d.changes.length === 0 ? (
          <s-box padding="base"><s-paragraph color="subdued">No price changes recorded for this product yet.</s-paragraph></s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="secondary">When</s-table-header>
              <s-table-header listSlot="primary">Variant</s-table-header>
              <s-table-header listSlot="inline">Field</s-table-header>
              <s-table-header listSlot="labeled">Before → After</s-table-header>
              <s-table-header listSlot="labeled">Who</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {d.changes.map((c) => (
                <s-table-row key={c.id} clickDelegate={`pc-${c.id}`}>
                  <s-table-cell><s-text color="subdued">{c.when}</s-text></s-table-cell>
                  <s-table-cell><s-link id={`pc-${c.id}`} href={`/app/log/${c.id}`}>{c.variant ?? "Default"}</s-link></s-table-cell>
                  <s-table-cell>{c.field}</s-table-cell>
                  <s-table-cell>{`${c.before ?? "None"} → ${c.after ?? "None"}`}</s-table-cell>
                  <s-table-cell><s-badge tone={actorTone(c.whoType)}>{c.who}</s-badge></s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <s-box border="base" borderRadius="base" padding="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-text type="strong">{value}</s-text>
      </s-stack>
    </s-box>
  );
}
