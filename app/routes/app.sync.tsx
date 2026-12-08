import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { syncShop } from "../lib/sync.server";
import { importState } from "../lib/stats.server";

export const config = { maxDuration: 60 };

/** Runs one sync pass (import step, activity check, attribution) for the signed-in store. */
export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  let error: string | null = null;
  try {
    await syncShop(session.shop, 40_000);
  } catch (err) {
    error = (err as Error).message;
  }
  return { state: await importState(session.shop), error };
}
