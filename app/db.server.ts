import postgres from "postgres";

type Db = ReturnType<typeof postgres>;

declare global {
  // eslint-disable-next-line no-var
  var __db: Db | undefined;
}

/**
 * Supabase's transaction pooler (port 6543) doesn't pass through every step of the Postgres protocol that this
 * driver uses, which leaves queries hanging. Session mode on the same host (port 5432) passes everything through.
 */
function sessionModeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    if (u.hostname.endsWith(".pooler.supabase.com") && u.port === "6543") u.port = "5432";
    return u.toString();
  } catch {
    return raw;
  }
}

/** Shared connection, created on first use. Every query uses fully qualified naga_log.* names. */
export function db(): Db {
  if (globalThis.__db) return globalThis.__db;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  globalThis.__db = postgres(sessionModeUrl(url), {
    prepare: false,
    max: 2,
    idle_timeout: 10, // serverless functions sleep between requests: don't keep idle connections
    max_lifetime: 60 * 5,
    connect_timeout: 10,
    // Shopify ids fit safely in a JS number
    types: {
      bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) },
    },
    transform: { undefined: null },
    connection: { application_name: "naga-change-log" },
  });
  return globalThis.__db;
}
