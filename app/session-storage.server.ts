import { Session } from "@shopify/shopify-app-react-router/server";
import type { SessionStorage } from "@shopify/shopify-app-session-storage";
import { db } from "./db.server";

/** Stores Shopify sessions in naga_log.sessions. */
export class PostgresSessionStorage implements SessionStorage {
  async storeSession(session: Session): Promise<boolean> {
    const data = session.toObject();
    await db()`
      insert into naga_log.sessions (id, shop, is_online, data, updated_at)
      values (${session.id}, ${session.shop}, ${session.isOnline}, ${db().json(data as never)}, now())
      on conflict (id) do update set shop = excluded.shop, is_online = excluded.is_online, data = excluded.data, updated_at = now()`;
    return true;
  }

  async loadSession(id: string): Promise<Session | undefined> {
    const rows = await db()`select data from naga_log.sessions where id = ${id}`;
    if (!rows.length) return undefined;
    return toSession(rows[0].data);
  }

  async deleteSession(id: string): Promise<boolean> {
    await db()`delete from naga_log.sessions where id = ${id}`;
    return true;
  }

  async deleteSessions(ids: string[]): Promise<boolean> {
    if (!ids.length) return true;
    await db()`delete from naga_log.sessions where id = any(${ids})`;
    return true;
  }

  async findSessionsByShop(shop: string): Promise<Session[]> {
    const rows = await db()`select data from naga_log.sessions where shop = ${shop}`;
    return rows.map((r) => toSession(r.data));
  }
}

function toSession(data: Record<string, unknown>): Session {
  const params = { ...data } as Record<string, unknown>;
  for (const key of ["expires", "refreshTokenExpires"]) {
    if (typeof params[key] === "string") params[key] = new Date(params[key] as string);
  }
  return new Session(params as never);
}
