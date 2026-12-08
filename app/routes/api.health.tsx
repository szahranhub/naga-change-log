import { db } from "../db.server";

/** Quick check that the app is running and can reach its database. Reveals nothing about the data or credentials. */
export async function loader() {
  try {
    await db()`select 1 from naga_log.settings limit 1`;
    return Response.json({ app: "ok", database: "ok" });
  } catch (err) {
    const e = err as Error & { code?: string };
    return Response.json({ app: "ok", database: "error", code: e.code ?? null, detail: scrub(e.message ?? ""), url: describeUrl() }, { status: 503 });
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
