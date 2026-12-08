const TABS: Array<[string, string]> = [
  ["/app/inventory", "Movements"],
  ["/app/inventory/alerts", "Alerts"],
  ["/app/inventory/stockouts", "Stock-outs"],
  ["/app/inventory/daily", "Daily report"],
];

/** Tabs across the Inventory pages. */
export function InventoryTabs({ current, alerts = 0 }: { current: string; alerts?: number }) {
  return (
    <s-stack direction="inline" gap="small-200">
      {TABS.map(([href, label]) => (
        <s-button key={href} href={href} variant={href === current ? "secondary" : "tertiary"}>
          {label === "Alerts" && alerts > 0 ? `Alerts (${alerts})` : label}
        </s-button>
      ))}
    </s-stack>
  );
}

/** Date range picker used on the Inventory pages; writes from/to into the URL. */
export function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="small">
      <s-date-field label="From" value={from} onChange={(e) => onChange(e.currentTarget.value || from, to)} />
      <s-date-field label="To" value={to} onChange={(e) => onChange(from, e.currentTarget.value || to)} />
    </s-grid>
  );
}

export function formatDuration(ms: number) {
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
}

export function downloadCsv(name: string, header: string[], rows: Array<Array<string | number | null>>) {
  const cell = (v: string | number | null) => {
    const s = v === null || v === undefined ? "" : String(v);
    const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const csv = "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
