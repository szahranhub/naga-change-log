# Naga Homme change log

A Shopify app, embedded in the Naga Homme admin, that keeps a searchable log of store changes:
prices, compare-at prices, costs, stock, product details, variants, product status and visibility,
collections, discounts, order edits/cancellations/refunds/fulfilments, and theme changes.

## Pages
- **Home**: changes today and this week, price and stock activity, 14-day chart, who made changes,
  latest changes, and the first-time import with progress.
- **Change log**: every change, newest first, with before → after, difference and who made it.
  Search (product, SKU, value, person), filter by type of change, person/source and date range. CSV export.
  Click a row for its details page (link to the item in Shopify, other changes to the same item).
- **Edit prices & stock**: change prices, compare-at prices and stock. Changes made here are logged
  under the signed-in staff member's name.
- **Settings**: data & sync, which types of change to record, sources to hide, how long to keep history,
  and the help contact.
- **Help**: user guide and FAQ.

## Who made a change
On the store's current Shopify plan, Shopify does not tell apps which staff member made an edit in the
admin. The log therefore shows:
- the staff member's **name** for changes made in this app's editor;
- **Staff (Shopify admin)** when Shopify reports a staff edit without a name (status, create/delete, visibility);
- the **app name** (Flow Platform, Bosta Shipping, …) when an app made it;
- **Order #… / Refund on #…** for stock moved by orders;
- **Staff or app (not reported by Shopify)** when Shopify gives no source. Price and stock edits made in
  the regular admin screens usually land here.

## How it works
- Shopify change notifications (webhooks) arrive at `/webhooks`. Each is compared with the last known state
  in the database to record before → after values.
- A sync reads Shopify's activity records to work out who made recent changes, and on first use imports the
  last 3 months of past activity. Syncs run from the browser while the app is open (Home and Settings).
  `/api/cron` can also be called on a schedule (pg_cron with the vault secret `naga_log_cron_secret`); no schedule
  is set up at the moment.
- Data lives in the `naga_log` schema of the Supabase project "New Digital Management Pro", isolated from
  everything else there. The app logs in as its own role, `naga_log_app`, which can only use that schema.

## Environment variables (Vercel)
| Name | Value |
| --- | --- |
| `SHOPIFY_API_KEY` | Client ID from the app in the Shopify Dev Dashboard |
| `SHOPIFY_API_SECRET` | Client secret from the same page (mark as Sensitive) |
| `SHOPIFY_APP_URL` | The app's Vercel URL, e.g. `https://naga-change-log.vercel.app` |
| `SCOPES` | `read_products,write_products,read_inventory,write_inventory,read_locations,read_orders,read_order_edits,read_fulfillments,read_discounts,read_themes,read_shipping` |
| `DATABASE_URL` | Supabase transaction pooler string for the `naga_log_app` role (mark as Sensitive) |
| `SHOP_TIMEZONE` | `Africa/Cairo` |

`DATABASE_URL` format: `postgresql://naga_log_app.bqmnfpsokfqydozetwnd:PASSWORD@aws-0-eu-west-1.pooler.supabase.com:6543/postgres`

## Development
```
npm install
npm test        # comparison and attribution logic
npm run typecheck
npm run build
```
Database schema: `supabase/schema.sql`.
