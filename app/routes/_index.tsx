import { redirect, type LoaderFunctionArgs } from "react-router";

// Shopify opens the app URL with ?shop=...&host=...; send it on to the app, keeping those parameters.
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  if (url.searchParams.get("shop")) throw redirect(`/app?${url.searchParams.toString()}`);
  return new Response("Naga Homme change log. Open it from the Apps section of the Shopify admin.", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
