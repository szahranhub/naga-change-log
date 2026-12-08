import { normMoney, numericId } from "./diff";

type AdminGraphql = { graphql: (query: string, opts?: { variables?: Record<string, unknown> }) => Promise<Response> };

export type ShippingSnapshot = { name: string; isDefault: boolean; data: Record<string, string | null>; complete: boolean };

async function run<T>(admin: AdminGraphql, query: string, variables: Record<string, unknown>): Promise<T | null> {
  const res = await admin.graphql(query, { variables });
  const json = (await res.json()) as { data?: T };
  return json.data ?? null;
}

type Money = { amount: string; currencyCode: string };
type Method = {
  name: string; active: boolean;
  rateProvider: { __typename: string; price?: Money; fixedFee?: { amount: string } | null; percentageOfRateFee?: number | null; carrierService?: { name: string } | null } | null;
  methodConditions: Array<{ field: string; operator: string; conditionCriteria: { __typename: string; amount?: string; currencyCode?: string; value?: number; unit?: string } }>;
};
type Zone = {
  zone: { name: string; countries: Array<{ name: string; code: { restOfWorld: boolean }; provinces: Array<{ name: string }> }> };
  methodDefinitions: { nodes: Method[] };
};

const FIELD_WORDS: Record<string, string> = { TOTAL_WEIGHT: "weight", TOTAL_PRICE: "order total" };
const OP_WORDS: Record<string, string> = { GREATER_THAN_OR_EQUAL_TO: "from", LESS_THAN_OR_EQUAL_TO: "up to" };

function describeMethod(m: Method): string {
  const rp = m.rateProvider;
  let rate = "—";
  if (rp?.__typename === "DeliveryRateDefinition" && rp.price) {
    const n = normMoney(rp.price.amount);
    rate = n === "0" ? "Free" : `${n} ${rp.price.currencyCode}`;
  } else if (rp?.__typename === "DeliveryParticipant") {
    rate = `Carrier-calculated${rp.carrierService?.name ? ` (${rp.carrierService.name})` : ""}`;
  }
  const conds = m.methodConditions.map((c) => {
    const k = c.conditionCriteria;
    const v = k.__typename === "MoneyV2" ? `${normMoney(k.amount)} ${k.currencyCode}` : `${k.value} ${String(k.unit ?? "").toLowerCase()}`;
    return `${OP_WORDS[c.operator] ?? c.operator} ${v} ${FIELD_WORDS[c.field] ?? c.field.toLowerCase()}`;
  });
  return `${rate}${conds.length ? ` (${conds.join(", ")})` : ""}${m.active ? "" : " [off]"}`;
}

const ZONES = `
  nodes { zone { name countries { name code { restOfWorld } provinces { name } } }
    methodDefinitions(first: 10) { nodes { name active
      rateProvider { __typename ... on DeliveryRateDefinition { price { amount currencyCode } }
        ... on DeliveryParticipant { fixedFee { amount } percentageOfRateFee carrierService { name } } }
      methodConditions { field operator conditionCriteria { __typename ... on MoneyV2 { amount currencyCode } ... on Weight { value unit } } } } } }
  pageInfo { hasNextPage endCursor }`;

/** A delivery profile flattened to "label → value" entries so that each rate, zone and setting can be compared. */
export async function fetchShippingProfile(admin: AdminGraphql, id: number): Promise<ShippingSnapshot | null> {
  const gid = `gid://shopify/DeliveryProfile/${id}`;
  const head = await run<{ deliveryProfile: null | {
    name: string; default: boolean; productVariantsCount: { count: number } | null;
    profileLocationGroups: Array<{ locationGroup: { id: string; locations: { nodes: Array<{ name: string }> } } }>;
  } }>(admin, `query($id: ID!) { deliveryProfile(id: $id) { name default productVariantsCount { count }
      profileLocationGroups { locationGroup { id locations(first: 10) { nodes { name } } } } } }`, { id: gid });
  const p = head?.deliveryProfile;
  if (!p) return null;
  const data: Record<string, string | null> = { name: p.name, variants: p.default ? null : String(p.productVariantsCount?.count ?? 0) };
  let complete = true;
  const groups = p.profileLocationGroups;
  groups.forEach((g, i) => {
    data[`Ships from${groups.length > 1 ? ` (group ${i + 1})` : ""}`] = g.locationGroup.locations.nodes.map((n) => n.name).sort().join(", ") || null;
  });
  for (const g of groups) {
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const res: { deliveryProfile: { profileLocationGroups: Array<{ locationGroupZones: { nodes: Zone[]; pageInfo: { hasNextPage: boolean; endCursor: string } } }> } | null } | null =
        await run(admin, `query($id: ID!, $g: ID!, $after: String) { deliveryProfile(id: $id) {
          profileLocationGroups(locationGroupId: $g) { locationGroupZones(first: 12, after: $after) { ${ZONES} } } } }`,
        { id: gid, g: g.locationGroup.id, after });
      const zones: { nodes: Zone[]; pageInfo: { hasNextPage: boolean; endCursor: string } } | undefined =
        res?.deliveryProfile?.profileLocationGroups?.[0]?.locationGroupZones;
      if (!zones) { complete = false; break; }
      for (const z of zones.nodes) {
        const zname = z.zone.name;
        data[`Zone ${zname}`] = z.zone.countries
          .map((c) => (c.code.restOfWorld ? "Rest of world" : c.provinces.length ? `${c.name}: ${c.provinces.map((x) => x.name).sort().join(", ")}` : c.name))
          .join("; ");
        const seen = new Map<string, number>();
        for (const m of z.methodDefinitions.nodes) {
          const n = (seen.get(m.name) ?? 0) + 1;
          seen.set(m.name, n);
          data[`Rate ${zname} · ${m.name}${n > 1 ? ` #${n}` : ""}`] = describeMethod(m);
        }
      }
      if (!zones.pageInfo.hasNextPage) break;
      after = zones.pageInfo.endCursor;
      if (page === 19) complete = false;
    }
  }
  return { name: p.name, isDefault: p.default, data, complete };
}

export async function listShippingProfileIds(admin: AdminGraphql): Promise<number[]> {
  const res = await run<{ deliveryProfiles: { nodes: Array<{ id: string }> } }>(admin, `{ deliveryProfiles(first: 50) { nodes { id } } }`, {});
  return (res?.deliveryProfiles.nodes ?? []).map((n) => numericId(n.id)!).filter(Boolean);
}
