/** Small bar chart used on the summary and insights panels. */
export function Bars({ values, labels, label }: { values: number[]; labels: string[]; label: string }) {
  const max = Math.max(1, ...values);
  const w = 420 / values.length;
  const every = values.length > 14 ? Math.ceil(values.length / 7) : values.length > 8 ? 2 : 1;
  return (
    <svg viewBox="0 0 420 150" width="100%" role="img" aria-label={label}>
      {values.map((n, i) => {
        const h = Math.round((n / max) * 110);
        return (
          <g key={i}>
            <title>{`${labels[i]}: ${n} changes`}</title>
            <rect x={i * w + w * 0.15} y={120 - h} width={w * 0.7} height={Math.max(h, 1)} rx={3} fill="#C9A46A" />
            {i % every === 0 && <text x={i * w + w / 2} y={140} fontSize="9" textAnchor="middle" fill="#616161">{labels[i]}</text>}
          </g>
        );
      })}
    </svg>
  );
}
