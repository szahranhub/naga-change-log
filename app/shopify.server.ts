import {
  ApiVersion,
  AppDistribution,
  DeliveryMethod,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PostgresSessionStorage } from "./session-storage.server";
import { ensureShop } from "./lib/store.server";

export const API_VERSION = ApiVersion.October26;

const http = (path = "/webhooks") => ({ deliveryMethod: DeliveryMethod.Http as const, callbackUrl: path });

/** Every Shopify change notification the log listens to. */
export const WEBHOOK_TOPICS = [
  "APP_UNINSTALLED",
  "PRODUCTS_CREATE",
  "PRODUCTS_UPDATE",
  "PRODUCTS_DELETE",
  "INVENTORY_LEVELS_UPDATE",
  "INVENTORY_ITEMS_UPDATE",
  "COLLECTIONS_CREATE",
  "COLLECTIONS_UPDATE",
  "COLLECTIONS_DELETE",
  "DISCOUNTS_CREATE",
  "DISCOUNTS_UPDATE",
  "DISCOUNTS_DELETE",
  "ORDERS_CREATE",
  "ORDERS_CANCELLED",
  "ORDERS_EDITED",
  "REFUNDS_CREATE",
  "FULFILLMENTS_CREATE",
  "PROFILES_CREATE",
  "PROFILES_UPDATE",
  "PROFILES_DELETE",
  "THEMES_CREATE",
  "THEMES_UPDATE",
  "THEMES_PUBLISH",
  "THEMES_DELETE",
] as const;

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: API_VERSION,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PostgresSessionStorage(),
  distribution: AppDistribution.SingleMerchant,
  // Online tokens tell us which staff member is using the app; the offline token is kept too for background work.
  useOnlineTokens: true,
  webhooks: Object.fromEntries(WEBHOOK_TOPICS.map((t) => [t, http()])),
  hooks: {
    afterAuth: async ({ session }) => {
      await ensureShop(session.shop);
      await shopify.registerWebhooks({ session });
    },
  },
});

export default shopify;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const registerWebhooks = shopify.registerWebhooks;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const login = shopify.login;
