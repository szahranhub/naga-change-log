import postgres from "postgres";

type Db = ReturnType<typeof postgres>;

declare global {
  // eslint-disable-next-line no-var
  var __db: Db | undefined;
}

/** Shared connection, created on first use. Every query uses fully qualified naga_log.* names. */
export function db(): Db {
  if (globalThis.__db) return globalThis.__db;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  globalThis.__db = postgres(url, {
    prepare: false, // required by Supabase's transaction pooler
    max: 3,
    idle_timeout: 10, // serverless functions sleep between requests: don't keep idle connections
    max_lifetime: 60 * 5,
    connect_timeout: 15,
    // Shopify ids fit safely in a JS number
    types: {
      bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) },
    },
    transform: { undefined: null },
  });
  return globalThis.__db;
}
