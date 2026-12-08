import { db } from "../db.server";

/** Quick check that the app is running and can reach its database. Reveals nothing about the data. */
export async function loader() {
  try {
    await db()`select 1 from naga_log.settings limit 1`;
    return Response.json({ app: "ok", database: "ok" });
  } catch (err) {
    const msg = (err as Error).message ?? "";
    const reason = /DATABASE_URL/.test(msg) ? "DATABASE_URL is not set" : /password|auth/i.test(msg) ? "login rejected" : "unreachable";
    return Response.json({ app: "ok", database: reason }, { status: 503 });
  }
}
