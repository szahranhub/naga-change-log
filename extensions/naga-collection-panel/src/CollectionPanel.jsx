import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

const APP_URL = "https://naga-change-log.vercel.app";
const PING_EVERY_MS = 60_000;

export default async () => {
  render(<CollectionPanel />, document.body);
};

/** Posts "I have this product open" to the app and returns the product's latest changes. */
async function ping(productId, kind) {
  const token = await shopify.auth.idToken();
  const res = await fetch(`${APP_URL}/api/panel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ productId, kind }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function roleLabel(role) {
  if (role === "collaborator") return "Collaborator";
  if (role === "owner") return "Owner";
  return null;
}

function CollectionPanel() {
  const productId = shopify.data.selected?.[0]?.id;
  const kind = String(productId ?? "").includes("/Collection/") ? "collection" : "product";
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!productId) return undefined;
    let stopped = false;
    const run = () =>
      ping(productId, kind)
        .then((d) => {
          if (!stopped) {
            setData(d);
            setError(false);
          }
        })
        .catch(() => !stopped && setError(true));
    run();
    const timer = setInterval(run, PING_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [productId, kind]);

  const others = data?.viewers ?? [];
  const summary = data
    ? data.changes.length
      ? `Last change: ${data.changes[0].when} · ${data.changes[0].who}`
      : "No changes recorded yet"
    : "Loading…";

  return (
    <s-admin-block heading="Naga Change Log" collapsedSummary={summary}>
      <s-stack gap="base">
        {error && <s-text tone="critical">Couldn't reach Naga Change Log. Changes are still recorded.</s-text>}

        {others.length > 0 && (
          <s-stack gap="small-200">
            <s-text color="subdued">Also open now</s-text>
            {others.map((v) => (
              <s-stack direction="inline" gap="small-200" key={v.name}>
                <s-text>{v.name}</s-text>
                {roleLabel(v.role) && <s-badge tone="warning">{roleLabel(v.role)}</s-badge>}
              </s-stack>
            ))}
          </s-stack>
        )}

        <s-stack gap="small">
          <s-text color="subdued">Recent changes</s-text>
          {!data && !error && <s-text color="subdued">Loading…</s-text>}
          {data && data.changes.length === 0 && (
            <s-text color="subdued">No changes recorded for this {kind} yet.</s-text>
          )}
          {data?.changes.map((c) => (
            <s-stack gap="none" key={c.id}>
              <s-text>{c.values ? `${c.what}: ${c.values}` : c.what}</s-text>
              <s-text color="subdued">{`${c.when} · ${c.who}`}</s-text>
            </s-stack>
          ))}
        </s-stack>

        <s-link href={`app:app/log/${data?.changes?.[0]?.id ?? ""}`.replace(/\/$/, "")}>Open in Naga Change Log</s-link>
        <s-text color="subdued">
          This card notes who has the {kind} open, so changes Shopify doesn't name can be attributed.
        </s-text>
      </s-stack>
    </s-admin-block>
  );
}
