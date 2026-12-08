import { db } from "../db.server";

/** Quick check that the app is running and can reach its database. Reveals nothing about the data or credentials. */
export async function loader() {
  try {
    await db()`select 1 from naga_log.settings limit 1`;
    return Response.json({ app: "ok", database: "ok", shopify: shopifyConfig() });
  } catch (err) {
    const e = err as Error & { code?: string };
    return Response.json(
      { app: "ok", database: "error", code: e.code ?? null, detail: scrub(e.message ?? ""), url: describeUrl(), poolerHosts: await probeHosts() },
      { status: 503 },
    );
  }
}

/** Remove anything that could be part of the connection string or password. */
function scrub(msg: string) {
  const url = process.env.DATABASE_URL ?? "";
  let out = msg;
  try {
    const u = new URL(url);
    if (u.password) out = out.split(decodeURIComponent(u.password)).join("***").split(u.password).join("***");
  } catch {
    /* ignore */
  }
  if (url) out = out.split(url).join("***");
  return out.slice(0, 300);
}

/** Shape of the connection string without the password, to spot typos. */
function describeUrl() {
  const raw = process.env.DATABASE_URL;
  if (!raw) return "DATABASE_URL is not set";
  try {
    const u = new URL(raw.trim());
    return {
      scheme: u.protocol,
      user: decodeURIComponent(u.username),
      passwordSet: u.password.length > 0,
      passwordHasBrackets: /[[\]]/.test(decodeURIComponent(u.password)),
      host: u.hostname,
      port: u.port,
      database: u.pathname,
      hasSpacesOrQuotes: /\s|["']/.test(raw),
    };
  } catch {
    return { parse: "not a valid URL", hasSpacesOrQuotes: /\s|["']/.test(raw), startsWith: raw.slice(0, 13) };
  }
}

/** When the server name is wrong, try the region's two pooler names with the same login and say which one works. */
async function probeHosts() {
  const raw = process.env.DATABASE_URL;
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)) return null;
  const { default: postgres } = await import("postgres");
  const results: Record<string, string> = {};
  for (const host of ["aws-0-eu-west-1.pooler.supabase.com", "aws-1-eu-west-1.pooler.supabase.com"]) {
    const sql = postgres({
      host, port: 6543, database: "postgres", username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password), prepare: false, max: 1, connect_timeout: 8,
    });
    try {
      await sql`select 1`;
      results[host] = "works";
    } catch (err) {
      results[host] = scrub((err as Error).message ?? "failed");
    } finally {
      await sql.end({ timeout: 1 }).catch(() => {});
    }
  }
  return results;
}

/** Shopify settings, without the secret itself: the Client ID is public; only the secret's shape is shown. */
function shopifyConfig() {
  const key = process.env.SHOPIFY_API_KEY ?? "";
  const secret = process.env.SHOPIFY_API_SECRET ?? "";
  return {
    apiKey: key || "not set",
    apiKeyHasSpaces: /\s/.test(key),
    secretSet: secret.length > 0,
    secretLength: secret.length,
    secretHasSpacesOrQuotes: /\s|["']/.test(secret),
    secretLooksLikeClientSecret: /^shpss_/.test(secret.trim()),
    appUrl: process.env.SHOPIFY_APP_URL || "not set",
    scopes: process.env.SCOPES || "not set",
  };
}
