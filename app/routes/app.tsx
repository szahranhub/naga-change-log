import { data, Outlet, useLoaderData, useRouteError, type HeadersFunction, type LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate, addDocumentResponseHeaders } from "../shopify.server";
import { ensureShop } from "../lib/store.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  await ensureShop(session.shop);
  const headers = new Headers();
  addDocumentResponseHeaders(request, headers);
  return data({ apiKey: process.env.SHOPIFY_API_KEY || "" }, { headers });
}

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();
  return (
    <AppProvider apiKey={apiKey}>
      <ui-nav-menu>
        <a href="/app" rel="home">Home</a>
        <a href="/app/log">Change log</a>
        <a href="/app/insights">Insights</a>
        <a href="/app/prices">Prices</a>
        <a href="/app/inventory">Inventory</a>
        <a href="/app/editor">Edit prices &amp; stock</a>
        <a href="/app/settings">Settings</a>
        <a href="/app/help">Help</a>
      </ui-nav-menu>
      <Outlet />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
