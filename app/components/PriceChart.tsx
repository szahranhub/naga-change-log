type Point = { t: number; price: number | null; compare: number | null };
type Marker = { t: number; kind: "start" | "end" };

const W = 760;
const H = 280;
const PAD = { l: 64, r: 16, t: 20, b: 52 };

const fmtMoney = (v: number) => `EGP ${v.toLocaleString("en", { maximumFractionDigits: 2 })}`;
const fmtDay = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", day: "2-digit", month: "short" }).format(t);
const fmtFull = (t: number) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(t);

/** Step chart of price (solid) and compare-at price (dashed), with sale start and end markers. */
export function PriceChart({ points, markers }: { points: Point[]; markers: Marker[] }) {
  const values = points.flatMap((p) => [p.price, p.compare]).filter((v): v is number => v !== null);
  if (!values.length || points.length < 2) return <s-paragraph color="subdued">No price data recorded yet.</s-paragraph>;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) {
    lo = lo * 0.9;
    hi = hi * 1.1 || 1;
  } else {
    const pad = (hi - lo) * 0.12;
    lo = Math.max(0, lo - pad);
    hi = hi + pad;
  }
  const x = (t: number) => PAD.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);

  const stepPath = (key: "price" | "compare") => {
    let d = "";
    let prev: number | null = null;
    for (let i = 0; i < points.length; i++) {
      const v = points[i][key];
      const px = x(points[i].t);
      if (v === null) {
        prev = null;
        continue;
      }
      if (prev === null) d += `M${px},${y(v)}`;
      else d += `H${px}V${y(v)}`;
      prev = v;
      if (i === points.length - 1) d += `H${px}`;
    }
    return d;
  };

  const ticksY = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const ticksX = Array.from({ length: 6 }, (_, i) => t0 + ((t1 - t0) * i) / 5);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Price history chart">
      {ticksY.map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="#e3e3e3" />
          <text x={PAD.l - 8} y={y(v) + 4} fontSize="10" textAnchor="end" fill="#616161">{Math.round(v).toLocaleString("en")}</text>
        </g>
      ))}
      {ticksX.map((t) => (
        <text key={t} x={x(t)} y={H - 34} fontSize="10" textAnchor="middle" fill="#616161">{fmtDay(t)}</text>
      ))}
      {markers.map((m, i) => (
        <g key={i}>
          <line x1={x(m.t)} x2={x(m.t)} y1={PAD.t} y2={H - PAD.b} stroke={m.kind === "start" ? "#29845a" : "#8e1f0b"} strokeDasharray="3 3" />
          <text x={x(m.t) + 4} y={PAD.t + 10 + (i % 2) * 12} fontSize="10" fill={m.kind === "start" ? "#29845a" : "#8e1f0b"}>
            {m.kind === "start" ? "Sale started" : "Sale ended"}
          </text>
          <title>{`${m.kind === "start" ? "Sale started" : "Sale ended"} · ${fmtFull(m.t)}`}</title>
        </g>
      ))}
      <path d={stepPath("compare")} fill="none" stroke="#8a8a8a" strokeWidth="2" strokeDasharray="6 4" />
      <path d={stepPath("price")} fill="none" stroke="#C9A46A" strokeWidth="2.5" />
      {points.slice(1, -1).map((p, i) => (
        p.price !== null && (
          <circle key={i} cx={x(p.t)} cy={y(p.price)} r="3.5" fill="#C9A46A">
            <title>{`${fmtFull(p.t)} · Price ${fmtMoney(p.price)}${p.compare !== null ? ` · Compare-at ${fmtMoney(p.compare)}` : ""}`}</title>
          </circle>
        )
      ))}
      <g transform={`translate(${PAD.l}, ${H - 4})`}>
        <line x1="0" x2="18" y1="-3" y2="-3" stroke="#C9A46A" strokeWidth="2.5" />
        <text x="24" y="0" fontSize="10" fill="#303030">Price</text>
        <line x1="70" x2="88" y1="-3" y2="-3" stroke="#8a8a8a" strokeWidth="2" strokeDasharray="6 4" />
        <text x="94" y="0" fontSize="10" fill="#303030">Compare-at price</text>
      </g>
    </svg>
  );
}
