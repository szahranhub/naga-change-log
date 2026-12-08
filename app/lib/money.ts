// Small helpers safe to use in the browser.

/** Money as a canonical string ("199.00" -> "199", "199.50" -> "199.5"); empty -> null. */
export function normMoney(v: unknown, zeroIsNull = false): string | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (zeroIsNull && n === 0) return null;
  return String(Math.round(n * 100) / 100);
}

/** "gid://shopify/Product/123" or 123 or "123" -> 123 */
export function numericId(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const m = String(v).match(/(\d+)\s*$/);
  return m ? Number(m[1]) : null;
}

