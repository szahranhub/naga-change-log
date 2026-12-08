import { useEffect } from "react";
import { useActionData, useLoaderData, useNavigation, useSubmit, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { db } from "../db.server";
import { SHOP_TZ } from "../lib/query.server";
import { syncShop } from "../lib/sync.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const [state] = await db()`select * from naga_log.shops where shop = ${shop}`;
  const [counts] = await db()`
    select count(*)::int as total,
           count(*) filter (where occurred_at > now() - interval '24 hours')::int as today,
           count(*) filter (where actor_type = 'pending')::int as pending,
           min(occurred_at) as oldest
    from naga_log.change_log where shop = ${shop}`;
  const [snap] = await db()`select count(*)::int as variants from naga_log.variant_snapshots where shop = ${shop}`;
  const fmt = (d: Date | null) =>
    d ? new Intl.DateTimeFormat("en-GB", { timeZone: SHOP_TZ, dateStyle: "medium", timeStyle: "short" }).format(new Date(d)) : "—";
  return {
    installed: fmt(state?.installed_at ?? null),
    lastSync: fmt(state?.last_sync_at ?? null),
    lastNote: state?.last_sync_note ?? "Waiting for the first sync",
    snapshotDone: Boolean(state?.snapshot_done),
    variants: snap.variants,
    backfillDone: Boolean(state?.backfill_done),
    backfillUpTo: fmt(state?.backfill_cursor ?? null),
    backfillCount: state?.backfill_count ?? 0,
    total: counts.total, today: counts.today, pending: counts.pending, oldest: fmt(counts.oldest),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const result = await syncShop(session.shop, 25_000);
  return { notes: result.notes.filter(Boolean) };
}

export default function Status() {
  const s = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const submit = useSubmit();
  const nav = useNavigation();
  useEffect(() => {
    if (result) shopify.toast.show("Sync finished");
  }, [result]);

  return (
    <s-page heading="Sync status">
      <s-button slot="primary-action" loading={nav.state === "submitting"} onClick={() => submit({}, { method: "post" })}>
        Sync now
      </s-button>

      <s-section heading="Overview">
        <s-stack gap="small">
          <s-paragraph>{`Changes logged: ${s.total.toLocaleString("en")} (${s.today.toLocaleString("en")} in the last 24 hours). Oldest entry: ${s.oldest}.`}</s-paragraph>
          <s-paragraph>{`Last sync: ${s.lastSync}. ${s.lastNote}`}</s-paragraph>
          <s-paragraph>{`Installed: ${s.installed}. The app checks Shopify every 5 minutes; price, stock and product edits arrive instantly.`}</s-paragraph>
          {s.pending > 0 && <s-paragraph>{`${s.pending} recent change(s) are still being matched to who made them.`}</s-paragraph>}
        </s-stack>
      </s-section>

      <s-section heading="First-time import">
        <s-stack gap="small">
          <s-stack direction="inline" gap="small">
            <s-badge tone={s.snapshotDone ? "success" : "info"}>{s.snapshotDone ? "Done" : "In progress"}</s-badge>
            <s-text>{`Current prices, stock and product details (${s.variants.toLocaleString("en")} variants recorded)`}</s-text>
          </s-stack>
          <s-stack direction="inline" gap="small">
            <s-badge tone={s.backfillDone ? "success" : "info"}>{s.backfillDone ? "Done" : "In progress"}</s-badge>
            <s-text>{s.backfillDone
              ? `Last year of store activity imported (${s.backfillCount.toLocaleString("en")} entries)`
              : `Importing the last year of store activity, now at ${s.backfillUpTo}`}</s-text>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="How changes are attributed">
        <s-unordered-list>
          <s-list-item>A person's name: the change was made in this app's "Edit prices & stock" page by that staff member.</s-list-item>
          <s-list-item>Staff (Shopify admin): Shopify says a staff member made it in the admin, but doesn't tell apps which one on this plan.</s-list-item>
          <s-list-item>An app name, such as Flow Platform or Bosta Shipping: that app made the change.</s-list-item>
          <s-list-item>Order or Refund: stock moved because of that order.</s-list-item>
          <s-list-item>Staff or app (not reported by Shopify): Shopify sent the change without saying where it came from. Price and stock edits made in the regular admin screens usually show this way.</s-list-item>
        </s-unordered-list>
        <s-paragraph color="subdued">History imported from before installation shows what happened and who did it, but not old "before" values for prices and stock: those are recorded from installation onwards.</s-paragraph>
      </s-section>
    </s-page>
  );
}
