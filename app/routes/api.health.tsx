import { db } from "../db.server";

/** Quick check that the app is running and can reach its database. Reveals nothing about data or settings. */
export async function loader() {
  const shopify = Boolean(process.env.SHOPIFY_API_KEY && process.env.SHOPIFY_API_SECRET?.startsWith("shpss_") && process.env.SHOPIFY_APP_URL);
  try {
    await db()`select 1 from naga_log.settings limit 1`;
    return Response.json({ app: "ok", database: "ok", shopifySettings: shopify ? "ok" : "check" });
  } catch (err) {
    const code = (err as { code?: string }).code ?? null;
    return Response.json({ app: "ok", database: "error", code, shopifySettings: shopify ? "ok" : "check" }, { status: 503 });
  }
}
