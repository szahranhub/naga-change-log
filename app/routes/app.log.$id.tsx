import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SHOP_TZ, getEntry } from "../lib/query.server";
import { CATEGORIES } from "../lib/categories";
import { actorTone, describeRow, formatValue } from "../lib/format";

const WHO_EXPLAINED: Record<string, string> = {
  staff: "Made in this app's Edit prices & stock page by the named staff member.",
  likely: "Shopify doesn't name who made this. This person had the product open in Shopify admin when it changed (seen by the Naga Change Log card on the product page), so they most likely made it.",
  staff_admin: "Shopify reports a staff member made this in the admin. On the store's plan, Shopify doesn't tell apps which one.",
  app: "Made by this app or integration.",
  order: "Stock moved because of this order or refund.",
  customer: "Caused by a customer, for example at checkout.",
  shopify: "Made automatically by Shopify.",
  unknown: "Shopify sent the change without saying where it came from. Price and stock edits in the regular admin screens usually show this way.",
  pending: "Still being matched to who made it. This takes up to 15 minutes.",
};

const ORIGIN: Record<string, string> = {
  webhook: "Live change notification from Shopify",
  event: "Shopify activity record",
  editor: "This app's editor",
  backfill: "History import",
};

const ADMIN_PATH: Record<string, string> = {
  product: "products", variant: "products", order: "orders", collection: "collections", discount: "discounts", theme: "themes",
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const entry = await getEntry(session.shop, Number(params.id));
  if (!entry) throw new Response("Not found", { status: 404 });
  const { row, related } = entry;
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, dateStyle: "full", timeStyle: "medium" });
  const short = new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const adminId = row.resource_type === "variant" ? row.product_id : row.resource_id;
  const path = ADMIN_PATH[row.resource_type];
  const details = (row.details ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    ...describeRow(row),
    category: CATEGORIES[row.category] ?? row.category,
    when: fmt.format(new Date(row.occurred_at)),
    before: formatValue(row.category, row.old_value),
    after: formatValue(row.category, row.new_value),
    delta: row.delta === null ? null : Number(row.delta),
    rawCategory: row.category,
    variant: row.variant_title, sku: row.sku, location: row.location,
    actorName: row.actor_name, actorType: row.actor_type, actorEmail: row.actor_email,
    whoExplained: WHO_EXPLAINED[row.actor_type] ?? "",
    origin: ORIGIN[row.origin] ?? row.origin,
    message: typeof details.message === "string" ? details.message : null,
    adminUrl: path && adminId ? `shopify://admin/${path}/${adminId}` : null,
    productId: row.product_id,
    resourceType: row.resource_type,
    related: related.map((r) => ({
      id: r.id, when: short.format(new Date(r.occurred_at)), ...describeRow({ ...r, resource_type: row.resource_type, resource_title: null, sku: null, location: null, details: null }),
      before: formatValue(r.category, r.old_value), after: formatValue(r.category, r.new_value),
      actorName: r.actor_name, actorType: r.actor_type,
    })),
  };
}

export default function Entry() {
  const e = useLoaderData<typeof loader>();
  const money = ["price", "compare_at_price", "cost"].includes(e.rawCategory);
  return (
    <s-page heading={e.title}>
      <s-link slot="breadcrumb-actions" href="/app/log">Change log</s-link>
      {e.productId && ["price", "compare_at_price", "cost", "product", "variant", "status", "channel"].includes(e.rawCategory) && (
        <s-button slot="secondary-actions" href={`/app/prices/${e.productId}`}>Price history</s-button>
      )}
      {e.rawCategory === "inventory" && <s-button slot="secondary-actions" href="/app/inventory">Stock movements</s-button>}
      {e.adminUrl && (
        <s-button slot="secondary-actions" href={e.adminUrl} target="_blank">{`Open ${e.resourceType === "variant" ? "product" : e.resourceType} in Shopify`}</s-button>
      )}

      <s-section heading={e.what}>
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="base">
          <Field label="Before" value={e.before ?? "—"} />
          <Field label="After" value={e.after ?? "—"} />
          <Field
            label="Difference"
            value={e.delta === null ? "—" : `${e.delta > 0 ? "+" : ""}${money ? "EGP " : ""}${(Math.round(e.delta * 100) / 100).toLocaleString("en")}`}
          />
          <Field label="Type" value={e.category} />
        </s-grid>
        {e.message && <s-box paddingBlockStart="base"><s-paragraph color="subdued">{`Shopify's description: ${e.message}`}</s-paragraph></s-box>}
      </s-section>

      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(280px, 1fr))" gap="base">
        <s-section heading="Item">
          <s-stack gap="small">
            <Row label="Name" value={e.title} />
            {e.variant && <Row label="Variant" value={e.variant} />}
            {e.sku && <Row label="SKU" value={e.sku} />}
            {e.location && <Row label="Location" value={e.location} />}
          </s-stack>
        </s-section>

        <s-section heading="Who">
          <s-stack gap="small">
            <s-stack direction="inline" gap="small" alignItems="center">
              <s-badge tone={actorTone(e.actorType)}>{e.actorName}</s-badge>
              {e.actorEmail && <s-text color="subdued">{e.actorEmail}</s-text>}
            </s-stack>
            <s-paragraph color="subdued">{e.whoExplained}</s-paragraph>
          </s-stack>
        </s-section>

        <s-section heading="When & source">
          <s-stack gap="small">
            <Row label="When" value={e.when} />
            <Row label="Recorded from" value={e.origin} />
            <Row label="Entry" value={`#${e.id}`} />
          </s-stack>
        </s-section>
      </s-grid>

      <s-section heading="Other changes to this item" padding="none">
        {e.related.length === 0 ? (
          <s-box padding="base"><s-paragraph color="subdued">No other changes recorded for this item.</s-paragraph></s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="secondary">When</s-table-header>
              <s-table-header listSlot="primary">Change</s-table-header>
              <s-table-header listSlot="labeled">Before → After</s-table-header>
              <s-table-header listSlot="labeled">Who</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {e.related.map((r) => (
                <s-table-row key={r.id} clickDelegate={`rel-${r.id}`}>
                  <s-table-cell><s-text color="subdued">{r.when}</s-text></s-table-cell>
                  <s-table-cell>
                    <s-link id={`rel-${r.id}`} href={`/app/log/${r.id}`}>{r.what}</s-link>
                    {r.subtitle && <s-text color="subdued">{` · ${r.subtitle}`}</s-text>}
                  </s-table-cell>
                  <s-table-cell>{r.before || r.after ? `${r.before ?? "—"} → ${r.after ?? "—"}` : "—"}</s-table-cell>
                  <s-table-cell><s-badge tone={actorTone(r.actorType)}>{r.actorName}</s-badge></s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <s-box padding="base" border="base" borderRadius="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-text type="strong">{value}</s-text>
      </s-stack>
    </s-box>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <s-stack direction="inline" gap="small">
      <s-text color="subdued">{`${label}:`}</s-text>
      <s-text>{value}</s-text>
    </s-stack>
  );
}
