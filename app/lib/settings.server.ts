import { db } from "../db.server";
import { CATEGORIES } from "./categories";

export type ShopSettings = {
  /** Change types that are recorded. */
  categories: string[];
  /** Sources ("Who" values) hidden from the log unless picked in the Who filter. */
  hiddenActors: string[];
  /** Months of history to keep; 0 keeps everything. */
  retentionMonths: number;
  /** Shown on the Help page as the person to contact. */
  supportEmail: string;
  /** Flag stock drops with no order, staff or app behind them when at least this many units. */
  unexplainedMinUnits: number;
};

export const DEFAULT_SETTINGS: ShopSettings = {
  categories: Object.keys(CATEGORIES),
  hiddenActors: [],
  retentionMonths: 12,
  supportEmail: "",
  unexplainedMinUnits: 1,
};

const cache = new Map<string, { at: number; value: ShopSettings }>();

export async function getSettings(shop: string, fresh = false): Promise<ShopSettings> {
  const hit = cache.get(shop);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.value;
  const [row] = await db()`select settings from naga_log.shops where shop = ${shop}`;
  const stored = (row?.settings ?? {}) as Partial<ShopSettings>;
  const value: ShopSettings = {
    categories: Array.isArray(stored.categories) ? stored.categories.filter((c) => c in CATEGORIES) : DEFAULT_SETTINGS.categories,
    hiddenActors: Array.isArray(stored.hiddenActors) ? stored.hiddenActors.map(String) : [],
    retentionMonths: [0, 3, 6, 12, 24].includes(Number(stored.retentionMonths)) ? Number(stored.retentionMonths) : 12,
    supportEmail: typeof stored.supportEmail === "string" ? stored.supportEmail : "",
    unexplainedMinUnits: Math.max(1, Math.min(1000, Math.round(Number(stored.unexplainedMinUnits)) || 1)),
  };
  cache.set(shop, { at: Date.now(), value });
  return value;
}

export async function saveSettings(shop: string, s: ShopSettings) {
  await db()`update naga_log.shops set settings = ${db().json(s as never)} where shop = ${shop}`;
  cache.set(shop, { at: Date.now(), value: s });
}
