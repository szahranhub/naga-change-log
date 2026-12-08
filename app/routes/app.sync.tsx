import { redirect, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { db } from "../db.server";
import { syncShop } from "../lib/sync.server";
import { importState } from "../lib/stats.server";

/** If this address is ever opened as a page (for example after Shopify re-checks the sign-in), go to Home. */
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  return redirect(`/app${url.search}`);
}

/** Runs one sync pass (import step, activity check, attribution) for the signed-in store. */
export async function action({ request }: ActionFunctionArgs) {
  const { session, admin } = await authenticate.admin(request);
  let error: string | null = null;
  try {
    error = (await syncShop(session.shop, 35_000, admin)).error;
  } catch (err) {
    error = (err as Error).message ?? String(err);
    console.error("sync failed", err);
    await db()`update naga_log.shops set last_sync_note = ${"error: " + error.slice(0, 300)} where shop = ${session.shop}`.catch(() => {});
  }
  return Response.json({ state: await importState(session.shop), error });
}
