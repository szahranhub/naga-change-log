import { useEffect, useMemo, useRef, useState } from "react";
import { useActionData, useLoaderData, useNavigation, useSearchParams, useSubmit, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { db } from "../db.server";
import { normMoney, numericId } from "../lib/money";
import { recordChanges } from "../lib/store.server";

type Level = { locationId: string; locationName: string; available: number | null };
type Variant = {
  id: string; title: string; sku: string | null; price: string; compareAtPrice: string | null;
  inventoryItemId: string | null; tracked: boolean; levels: Level[];
};
type Product = { id: string; title: string; status: string; variants: Variant[] };

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  const user = session.onlineAccessInfo?.associated_user;
  const me = user ? `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim() || user.email || null : null;
  if (!q) return { q, products: [] as Product[], me };
  const res = await admin.graphql(
    `query($q: String!) {
      products(first: 10, query: $q, sortKey: RELEVANCE) {
        nodes { id title status
          variants(first: 100) { nodes { id title sku price compareAtPrice
            inventoryItem { id tracked inventoryLevels(first: 5) { nodes { location { id name } quantities(names: ["available"]) { quantity } } } } } } } } }`,
    { variables: { q } },
  );
  const json = (await res.json()) as { data: { products: { nodes: Array<Record<string, any>> } } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const products: Product[] = json.data.products.nodes.map((p) => ({
    id: p.id, title: p.title, status: p.status,
    variants: p.variants.nodes.map((v: any) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
      id: v.id, title: v.title === "Default Title" ? "Default" : v.title, sku: v.sku || null,
      price: v.price, compareAtPrice: v.compareAtPrice,
      inventoryItemId: v.inventoryItem?.id ?? null, tracked: Boolean(v.inventoryItem?.tracked),
      levels: (v.inventoryItem?.inventoryLevels.nodes ?? []).map((l: any) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
        locationId: l.location.id, locationName: l.location.name, available: l.quantities[0]?.quantity ?? null,
      })),
    })),
  }));
  return { q, products, me };
}

type Edit = {
  productId: string; productTitle: string; variantId: string; variantTitle: string; sku: string | null;
  inventoryItemId: string | null; field: "price" | "compare_at_price" | "available";
  locationId?: string; locationName?: string; oldValue: string | null; newValue: string | null;
};

export async function action({ request }: ActionFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const user = session.onlineAccessInfo?.associated_user;
  const actorName = user ? `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim() || user.email || `Staff ${user.id}` : "Staff (this app)";
  const actorEmail = user?.email ?? null;
  const { edits } = (await request.json()) as { edits: Edit[] };
  if (!Array.isArray(edits) || !edits.length) return { ok: false, errors: ["Nothing to save"] };

  const sql = db();
  const errors: string[] = [];
  let saved = 0;

  // 1. Record who is about to make each change, so the change notification Shopify sends back is attributed to them.
  const intents = new Map<Edit, number>();
  for (const e of edits) {
    const isInv = e.field === "available";
    const newValue = isInv ? String(Number(e.newValue)) : normMoney(e.newValue, e.field === "compare_at_price");
    e.newValue = newValue;
    const [row] = await sql`
      insert into naga_log.pending_edits (shop, key_type, key_id, location_id, field, new_value, actor_name, actor_email)
      values (${shop}, ${isInv ? "inventory" : "variant"}, ${numericId(isInv ? e.inventoryItemId : e.variantId)},
              ${isInv ? numericId(e.locationId) : null}, ${e.field}, ${newValue}, ${actorName}, ${actorEmail})
      returning id`;
    intents.set(e, row.id);
  }

  // 2. Prices: one call per product
  const byProduct = new Map<string, Edit[]>();
  for (const e of edits.filter((x) => x.field !== "available")) {
    byProduct.set(e.productId, [...(byProduct.get(e.productId) ?? []), e]);
  }
  const succeeded = new Set<Edit>();
  for (const [productId, list] of byProduct) {
    const variants = new Map<string, Record<string, string | null>>();
    for (const e of list) {
      const v = variants.get(e.variantId) ?? { id: e.variantId };
      if (e.field === "price") v.price = e.newValue;
      else v.compareAtPrice = e.newValue;
      variants.set(e.variantId, v);
    }
    const res = await admin.graphql(
      `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } } }`,
      { variables: { productId, variants: [...variants.values()] } },
    );
    const json = (await res.json()) as { data?: { productVariantsBulkUpdate: { userErrors: Array<{ message: string }> } } };
    const errs = json.data?.productVariantsBulkUpdate.userErrors ?? [{ message: "Shopify did not accept the change" }];
    if (errs.length) errors.push(`${list[0].productTitle}: ${errs.map((x) => x.message).join(", ")}`);
    else list.forEach((e) => succeeded.add(e));
  }

  // 3. Stock: one call, only applied if the quantity is still what the editor showed
  const inv = edits.filter((x) => x.field === "available");
  if (inv.length) {
    const ids = inv.map((e) => intents.get(e)).join("-");
    const res = await admin.graphql(
      `mutation($input: InventorySetQuantitiesInput!, $key: String!) {
        inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { field message } } }`,
      {
        variables: {
          key: crypto.randomUUID(),
          input: {
            name: "available",
            reason: "correction",
            referenceDocumentUri: `gid://naga-change-log/StaffEdit/${ids}`,
            quantities: inv.map((e) => ({
              inventoryItemId: e.inventoryItemId, locationId: e.locationId,
              quantity: Number(e.newValue), changeFromQuantity: e.oldValue === null ? null : Number(e.oldValue),
            })),
          },
        },
      },
    );
    const json = (await res.json()) as { data?: { inventorySetQuantities: { userErrors: Array<{ message: string }> } } };
    const errs = json.data?.inventorySetQuantities.userErrors ?? [{ message: "Shopify did not accept the stock change" }];
    if (errs.length) errors.push(`Stock: ${errs.map((x) => x.message).join(", ")}. Reload the product to see current stock.`);
    else inv.forEach((e) => succeeded.add(e));
  }

  // 4. Log the saved changes (unless Shopify's notification already arrived and was logged) and update the snapshot.
  for (const e of edits) {
    const intentId = intents.get(e)!;
    if (!succeeded.has(e)) {
      await sql`update naga_log.pending_edits set status = 'failed' where id = ${intentId}`;
      continue;
    }
    saved++;
    await sql.begin(async (q) => {
      const [intent] = await q`select status from naga_log.pending_edits where id = ${intentId} for update`;
      if (intent.status === "pending") {
        const isInv = e.field === "available";
        const location = e.locationName ?? null;
        await recordChanges(q, shop, [{
          category: isInv ? "inventory" : e.field, action: isInv ? "adjusted" : "updated", resourceType: "variant",
          resourceId: numericId(e.variantId), productId: numericId(e.productId), resourceTitle: e.productTitle,
          variantTitle: e.variantTitle === "Default" ? null : e.variantTitle, sku: e.sku,
          field: isInv ? "Available" : e.field === "price" ? "Price" : "Compare-at price",
          oldValue: isInv ? e.oldValue : normMoney(e.oldValue, e.field === "compare_at_price"), newValue: e.newValue,
          delta: e.oldValue !== null && e.newValue !== null ? Number(e.newValue) - Number(e.oldValue) : null,
          location: isInv ? location : null,
          details: { via: "Naga Change Log editor" },
        }], { occurredAt: new Date(), origin: "editor", actor: { type: "staff", name: actorName }, actorEmail });
        await q`update naga_log.pending_edits set status = 'done' where id = ${intentId}`;
      }
      if (e.field === "available") {
        await q`
          insert into naga_log.inventory_snapshots (shop, inventory_item_id, location_id, available, source_updated_at)
          values (${shop}, ${numericId(e.inventoryItemId)}, ${numericId(e.locationId)}, ${Number(e.newValue)}, now())
          on conflict (shop, inventory_item_id, location_id) do update set available = excluded.available, source_updated_at = excluded.source_updated_at`;
      } else if (e.field === "price") {
        await q`update naga_log.variant_snapshots set price = ${e.newValue} where shop = ${shop} and variant_id = ${numericId(e.variantId)}`;
      } else {
        await q`update naga_log.variant_snapshots set compare_at_price = ${e.newValue} where shop = ${shop} and variant_id = ${numericId(e.variantId)}`;
      }
    });
  }

  return { ok: errors.length === 0, saved, errors };
}

export default function Editor() {
  const { q, products, me } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [params, setParams] = useSearchParams();
  const submit = useSubmit();
  const nav = useNavigation();
  const [search, setSearch] = useState(q);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = nav.state === "submitting";

  useEffect(() => setDraft({}), [products]);
  useEffect(() => {
    if (!result) return;
    if (result.ok) shopify.toast.show(`${result.saved} change${result.saved === 1 ? "" : "s"} saved and logged`);
    else shopify.toast.show(result.errors?.[0] ?? "Some changes were not saved", { isError: true });
  }, [result]);

  const edits = useMemo(() => {
    const list: Edit[] = [];
    for (const p of products) {
      for (const v of p.variants) {
        const base = { productId: p.id, productTitle: p.title, variantId: v.id, variantTitle: v.title, sku: v.sku, inventoryItemId: v.inventoryItemId };
        const price = draft[`${v.id}:price`];
        if (price !== undefined && normMoney(price) !== normMoney(v.price)) list.push({ ...base, field: "price", oldValue: v.price, newValue: price });
        const cmp = draft[`${v.id}:compare_at_price`];
        if (cmp !== undefined && normMoney(cmp, true) !== normMoney(v.compareAtPrice, true))
          list.push({ ...base, field: "compare_at_price", oldValue: v.compareAtPrice, newValue: cmp });
        for (const l of v.levels) {
          const val = draft[`${v.id}:available:${l.locationId}`];
          if (val !== undefined && val !== "" && Number(val) !== l.available)
            list.push({ ...base, field: "available", locationId: l.locationId, locationName: l.locationName, oldValue: l.available === null ? null : String(l.available), newValue: val });
        }
      }
    }
    return list;
  }, [draft, products]);

  const invalid = edits.some((e) => e.field === "available" ? !/^-?\d+$/.test(String(e.newValue)) : e.newValue !== "" && !Number.isFinite(Number(e.newValue)));
  const locations = useMemo(() => {
    const m = new Map<string, string>();
    products.forEach((p) => p.variants.forEach((v) => v.levels.forEach((l) => m.set(l.locationId, l.locationName))));
    return [...m.entries()];
  }, [products]);

  function onSearch(value: string) {
    setSearch(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (value) next.set("q", value);
      else next.delete("q");
      setParams(next);
    }, 450);
  }

  const set = (key: string, value: string) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <s-page heading="Edit prices & stock" inlineSize="large">
      <s-button
        slot="primary-action"
        variant="primary"
        disabled={!edits.length || invalid || saving}
        loading={saving}
        onClick={() => submit({ edits } as never, { method: "post", encType: "application/json" })}
      >
        {edits.length ? `Save ${edits.length} change${edits.length === 1 ? "" : "s"}` : "Save"}
      </s-button>
      {edits.length > 0 && <s-button slot="secondary-actions" onClick={() => setDraft({})}>Discard</s-button>}
      <s-button slot="secondary-actions" href="/app/help#editor">Help</s-button>

      <s-section>
        <s-stack gap="small">
          <s-paragraph>
            {`Changes saved here are logged under your name${me ? ` (${me})` : ""}. Shopify doesn't tell apps who changed a price or stock in the regular admin screens, so use this page when the log needs to show who made the change.`}
          </s-paragraph>
          <s-search-field
            label="Find a product"
            placeholder="Product name or SKU"
            value={search}
            onInput={(e) => onSearch(e.currentTarget.value)}
          />
        </s-stack>
      </s-section>

      {products.map((p) => (
        <s-section key={p.id} heading={p.title} padding="none">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Variant</s-table-header>
              <s-table-header listSlot="secondary">SKU</s-table-header>
              <s-table-header listSlot="labeled">Price (EGP)</s-table-header>
              <s-table-header listSlot="labeled">Compare-at (EGP)</s-table-header>
              {locations.map(([id, name]) => (
                <s-table-header key={id} listSlot="labeled">{`Available · ${name}`}</s-table-header>
              ))}
            </s-table-header-row>
            <s-table-body>
              {p.variants.map((v) => (
                <s-table-row key={v.id}>
                  <s-table-cell>{v.title}</s-table-cell>
                  <s-table-cell>{v.sku ?? "—"}</s-table-cell>
                  <s-table-cell>
                    <s-text-field
                      label="Price" labelAccessibilityVisibility="exclusive"
                      value={draft[`${v.id}:price`] ?? v.price}
                      onInput={(e) => set(`${v.id}:price`, e.currentTarget.value)}
                    />
                  </s-table-cell>
                  <s-table-cell>
                    <s-text-field
                      label="Compare-at price" labelAccessibilityVisibility="exclusive"
                      value={draft[`${v.id}:compare_at_price`] ?? v.compareAtPrice ?? ""}
                      onInput={(e) => set(`${v.id}:compare_at_price`, e.currentTarget.value)}
                    />
                  </s-table-cell>
                  {locations.map(([locId]) => {
                    const l = v.levels.find((x) => x.locationId === locId);
                    return (
                      <s-table-cell key={locId}>
                        {l && v.tracked ? (
                          <s-text-field
                            label="Available" labelAccessibilityVisibility="exclusive"
                            value={draft[`${v.id}:available:${locId}`] ?? String(l.available ?? "")}
                            onInput={(e) => set(`${v.id}:available:${locId}`, e.currentTarget.value)}
                          />
                        ) : (
                          <s-text color="subdued">Not tracked</s-text>
                        )}
                      </s-table-cell>
                    );
                  })}
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
          <s-box padding="small">
            <s-link href={`/app/prices/${p.id.split("/").pop()}`}>Price history</s-link>
          </s-box>
        </s-section>
      ))}

      {!q && (
        <s-section>
          <s-stack gap="small" alignItems="center">
            <s-heading>Find a product to edit</s-heading>
            <s-paragraph color="subdued">Search by product name or SKU. You can change several variants and save them together.</s-paragraph>
          </s-stack>
        </s-section>
      )}
      {q && !products.length && (
        <s-section>
          <s-stack gap="small" alignItems="center">
            <s-heading>No products found</s-heading>
            <s-paragraph color="subdued">Check the spelling, or try part of the name or SKU.</s-paragraph>
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}
