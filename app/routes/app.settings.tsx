import { useEffect, useMemo, useState } from "react";
import { useActionData, useLoaderData, useNavigation, useSubmit, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { CATEGORIES } from "../lib/categories";
import { getSettings, saveSettings, type ShopSettings } from "../lib/settings.server";
import { filterOptions } from "../lib/query.server";
import { importState } from "../lib/stats.server";
import { HISTORY_LABEL } from "../lib/history";
import { ImportPanel } from "../components/ImportPanel";

const GROUPS: Array<{ heading: string; keys: string[] }> = [
  { heading: "Pricing", keys: ["price", "compare_at_price", "cost"] },
  { heading: "Stock", keys: ["inventory"] },
  { heading: "Products", keys: ["product", "variant", "status", "channel"] },
  { heading: "Store", keys: ["collection", "discount", "shipping", "theme", "content"] },
  { heading: "Orders & other", keys: ["order", "other"] },
];

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, admin } = await authenticate.admin(request);
  const [settings, opts, state] = await Promise.all([
    getSettings(session.shop, true),
    filterOptions(session.shop),
    importState(session.shop),
  ]);
  let totalVariants: number | null = null;
  if (state && !state.snapshotDone) {
    const res = await admin.graphql(`{ productVariantsCount(limit: null) { count } }`);
    const json = (await res.json()) as { data?: { productVariantsCount?: { count: number } } };
    totalVariants = json.data?.productVariantsCount?.count ?? null;
  }
  // Offer every known source, plus any hidden one that no longer appears in the log.
  const sources = [...new Set([...opts.actors.map((a) => a.name), ...settings.hiddenActors])];
  return { settings, sources, state, totalVariants };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const body = (await request.json()) as Partial<ShopSettings>;
  const email = String(body.supportEmail ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "The help contact must be an email address." };
  const next: ShopSettings = {
    categories: (body.categories ?? []).filter((c) => c in CATEGORIES),
    hiddenActors: (body.hiddenActors ?? []).map(String).slice(0, 100),
    retentionMonths: [0, 3, 6, 12, 24].includes(Number(body.retentionMonths)) ? Number(body.retentionMonths) : 12,
    supportEmail: email,
    unexplainedMinUnits: Math.max(1, Math.min(1000, Math.round(Number(body.unexplainedMinUnits)) || 1)),
  };
  if (!next.categories.length) return { ok: false, error: "Keep at least one type of change switched on." };
  await saveSettings(session.shop, next);
  return { ok: true, error: null };
}

export default function Settings() {
  const { settings, sources, state, totalVariants } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const submit = useSubmit();
  const nav = useNavigation();
  const [draft, setDraft] = useState<ShopSettings>(settings);
  const saving = nav.state === "submitting";

  useEffect(() => setDraft(settings), [settings]);
  useEffect(() => {
    if (!result) return;
    if (result.ok) shopify.toast.show("Settings saved");
    else shopify.toast.show(result.error ?? "Couldn't save settings", { isError: true });
  }, [result]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(settings), [draft, settings]);
  const toggle = (list: string[], value: string, on: boolean) => (on ? [...new Set([...list, value])] : list.filter((v) => v !== value));

  return (
    <s-page heading="Settings">
      <s-button
        slot="primary-action" variant="primary" disabled={!dirty || saving} loading={saving}
        onClick={() => submit(draft as never, { method: "post", encType: "application/json" })}
      >
        Save
      </s-button>
      {dirty && <s-button slot="secondary-actions" onClick={() => setDraft(settings)}>Discard changes</s-button>}

      {state && state.webhooksRefused.length > 0 && (
        <s-banner tone="warning" heading="Shopify isn't sending some change notifications">
          <s-stack gap="small">
            <s-paragraph>
              {`Not allowed yet: ${state.webhooksRefused.map((t) => t.toLowerCase().replace(/_/g, " ")).join(", ")}. `}
              Order notifications carry customer details, so Shopify asks apps to declare why they need them.
            </s-paragraph>
            <s-paragraph>
              To fix it: in the Shopify Dev Dashboard open Naga Change Log, go to API access, find Protected customer data
              access, choose Request access, select the reason "Store management" (or similar), save, then press Sync now here.
              Everything else is recorded normally in the meantime.
            </s-paragraph>
          </s-stack>
        </s-banner>
      )}

      <s-section heading="Data & sync">
        <s-stack gap="base">
          <s-paragraph color="subdued">
            {`Price, stock and product edits arrive from Shopify within seconds. Who made each change, and the import of the ${HISTORY_LABEL}, are worked out during a sync, which runs when the app is open.`}
          </s-paragraph>
          {state && <ImportPanel initial={state} totalVariants={totalVariants} />}
        </s-stack>
      </s-section>

      <s-section heading="What to record">
        <s-stack gap="base">
          <s-paragraph color="subdued">
            Switch off types you don't need to keep the log focused. Changes made in this app's editor are always recorded.
          </s-paragraph>
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))" gap="base">
            {GROUPS.map((g) => (
              <s-stack key={g.heading} gap="small-200">
                <s-text type="strong">{g.heading}</s-text>
                {g.keys.map((k) => (
                  <s-checkbox
                    key={k}
                    label={CATEGORIES[k]}
                    checked={draft.categories.includes(k)}
                    onChange={(e) => setDraft({ ...draft, categories: toggle(draft.categories, k, e.currentTarget.checked) })}
                  />
                ))}
              </s-stack>
            ))}
          </s-grid>
          <s-stack direction="inline" gap="small">
            <s-button variant="tertiary" onClick={() => setDraft({ ...draft, categories: Object.keys(CATEGORIES) })}>Record everything</s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="Hide sources from the log">
        <s-stack gap="base">
          <s-paragraph color="subdued">
            Hide busy sources, such as an app that republishes products all day. Their changes are still recorded and you
            can show them at any time from the Change log or by picking them in the Who filter.
          </s-paragraph>
          {sources.length === 0 ? (
            <s-paragraph color="subdued">Sources appear here once changes have been recorded.</s-paragraph>
          ) : (
            <s-grid gridTemplateColumns="repeat(auto-fit, minmax(240px, 1fr))" gap="small">
              {sources.map((name) => (
                <s-checkbox
                  key={name}
                  label={name}
                  checked={draft.hiddenActors.includes(name)}
                  onChange={(e) => setDraft({ ...draft, hiddenActors: toggle(draft.hiddenActors, name, e.currentTarget.checked) })}
                />
              ))}
            </s-grid>
          )}
        </s-stack>
      </s-section>

      <s-section heading="Stock alerts">
        <s-number-field
          label="Flag unexplained stock drops of at least"
          suffix="units"
          min={1}
          max={1000}
          step={1}
          details="A drop is unexplained when no order, staff member or app is behind it. These appear under Inventory → Alerts and on Home."
          value={String(draft.unexplainedMinUnits)}
          onInput={(e) => setDraft({ ...draft, unexplainedMinUnits: Number(e.currentTarget.value) || 1 })}
        />
      </s-section>

      <s-section heading="History">
        <s-select
          label="Keep changes for"
          details="Older entries are deleted automatically during the next sync."
          onChange={(e) => setDraft({ ...draft, retentionMonths: Number(e.currentTarget.value) })}
        >
          {[[3, "3 months"], [6, "6 months"], [12, "12 months"], [24, "24 months"], [0, "Forever"]].map(([v, l]) => (
            <s-option key={v} value={String(v)} selected={draft.retentionMonths === v}>{String(l)}</s-option>
          ))}
        </s-select>
      </s-section>

      <s-section heading="Help contact">
        <s-email-field
          label="Who staff should contact with questions"
          details="Shown on the Help page. Leave empty to hide it."
          placeholder="name@example.com"
          value={draft.supportEmail}
          onInput={(e) => setDraft({ ...draft, supportEmail: e.currentTarget.value })}
        />
      </s-section>
    </s-page>
  );
}
