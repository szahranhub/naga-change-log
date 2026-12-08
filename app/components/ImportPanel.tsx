import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { HISTORY_LABEL } from "../lib/history";

export type ImportState = {
  started: boolean;
  snapshotDone: boolean;
  variantsRecorded: number;
  historyDone: boolean;
  historyPct: number;
  historyCount: number;
  lastSyncAt: string | null;
  lastSyncNote: string | null;
  complete: boolean;
  webhooksRefused?: string[];
};

type SyncResult = { state: ImportState | null; error: string | null };

export function timeAgo(iso: string | null) {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export function Bar({ pct }: { pct: number }) {
  return (
    <div style={{ height: 8, borderRadius: 4, background: "var(--p-color-bg-fill-secondary, #e3e3e3)", overflow: "hidden" }}>
      <div style={{ width: `${pct}%`, height: "100%", background: "var(--p-color-bg-fill-success, #29845a)", transition: "width .4s" }} />
    </div>
  );
}

/**
 * Shows import progress and runs sync passes from the browser while the page is open.
 * autoSync: quietly run one pass on open when the last sync is older than 5 minutes.
 */
export function ImportPanel({ initial, totalVariants, autoSync = false, compact = false }: {
  initial: ImportState; totalVariants: number | null; autoSync?: boolean; compact?: boolean;
}) {
  const revalidator = useRevalidator();
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<ImportState>(initial);
  const runningRef = useRef(false);

  useEffect(() => setState(initial), [initial]);

  /**
   * One sync pass. Calls the app directly with Shopify's sign-in token, so a failed sign-in check shows a message
   * instead of navigating away.
   */
  async function runOnce(): Promise<boolean> {
    setBusy(true);
    try {
      const token = await shopify.idToken();
      const res = await fetch("/app/sync", { method: "POST", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      const ct = res.headers.get("content-type") ?? "";
      if (!res.ok || !ct.includes("application/json")) throw new Error(res.status === 401 ? "Your Shopify session expired. Reload the page and try again." : `The app answered ${res.status}.`);
      const data = (await res.json()) as SyncResult;
      if (data.state) setState(data.state);
      revalidator.revalidate();
      if (data.error) throw new Error(data.error);
      return Boolean(data.state?.complete);
    } catch (err) {
      shopify.toast.show(`Sync stopped: ${(err as Error).message}`.slice(0, 120), { isError: true });
      runningRef.current = false;
      setRunning(false);
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function loop() {
    while (runningRef.current) {
      const done = await runOnce();
      if (done && runningRef.current) {
        shopify.toast.show("Import finished");
        break;
      }
    }
    runningRef.current = false;
    setRunning(false);
  }

  useEffect(() => {
    if (!autoSync || !initial.complete) return;
    const stale = !initial.lastSyncAt || Date.now() - new Date(initial.lastSyncAt).getTime() > 5 * 60_000;
    if (stale) void runOnce();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => {
    runningRef.current = true;
    setRunning(true);
    void loop();
  };
  const stop = () => {
    runningRef.current = false;
    setRunning(false);
  };

  const catalogPct = state.snapshotDone ? 100 : totalVariants ? Math.min(99, Math.round((state.variantsRecorded / totalVariants) * 100)) : 0;

  if (compact && state.complete) {
    return (
      <s-stack direction="inline" gap="small" alignItems="center">
        <s-badge tone="success">Up to date</s-badge>
        <s-text color="subdued">{`Last sync ${timeAgo(state.lastSyncAt)}`}</s-text>
        <s-button variant="tertiary" loading={busy} onClick={() => void runOnce()}>Sync now</s-button>
      </s-stack>
    );
  }

  return (
    <s-stack gap="base">
      {!state.complete && (
        <s-paragraph>
          {running
            ? "Importing. Keep this page open; each step takes about 40 seconds. You can use other Shopify pages in another tab."
            : state.started
              ? "The import is paused. Press Continue import to carry on where it stopped."
              : `Before the log can show before → after values, the app records your current prices, stock and product details, then imports store activity from the ${HISTORY_LABEL}.`}
        </s-paragraph>
      )}
      <s-stack gap="small-200">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-badge tone={state.snapshotDone ? "success" : running ? "info" : "neutral"}>{state.snapshotDone ? "Done" : running ? "Running" : "To do"}</s-badge>
          <s-text>{`Current catalogue: ${state.variantsRecorded.toLocaleString("en")}${totalVariants ? ` of ${totalVariants.toLocaleString("en")}` : ""} variants`}</s-text>
        </s-stack>
        <Bar pct={catalogPct} />
      </s-stack>
      <s-stack gap="small-200">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-badge tone={state.historyDone ? "success" : running && state.snapshotDone ? "info" : "neutral"}>{state.historyDone ? "Done" : running && state.snapshotDone ? "Running" : "To do"}</s-badge>
          <s-text>{`Activity from the ${HISTORY_LABEL}: ${state.historyPct}% (${state.historyCount.toLocaleString("en")} entries)`}</s-text>
        </s-stack>
        <Bar pct={state.historyPct} />
      </s-stack>
      <s-stack direction="inline" gap="small" alignItems="center">
        {state.complete ? (
          <s-button loading={busy} onClick={() => void runOnce()}>Sync now</s-button>
        ) : running ? (
          <s-button onClick={stop} loading={busy && !running}>Pause import</s-button>
        ) : (
          <s-button variant="primary" onClick={start}>{state.started ? "Continue import" : "Start import"}</s-button>
        )}
        <s-text color="subdued">{`Last sync ${timeAgo(state.lastSyncAt)}`}</s-text>
      </s-stack>
    </s-stack>
  );
}
