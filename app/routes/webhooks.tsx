import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleWebhook } from "../lib/webhooks.server";

/** Every change notification from Shopify arrives here; the signature is checked before anything is recorded. */
export async function action({ request }: ActionFunctionArgs) {
  const { topic, shop, payload, admin } = await authenticate.webhook(request);
  try {
    await handleWebhook(String(topic), shop, payload, admin ?? undefined);
  } catch (err) {
    console.error(`webhook ${topic} for ${shop} failed`, err);
    return new Response("error", { status: 500 }); // Shopify retries
  }
  return new Response();
}
