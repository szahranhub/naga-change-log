import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { getSettings } from "../lib/settings.server";
import { HISTORY_LABEL } from "../lib/history";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const { supportEmail } = await getSettings(session.shop);
  return { supportEmail };
}

const CONTENTS: Array<[string, string]> = [
  ["start", "Getting started"],
  ["log", "Reading the change log"],
  ["who", "Who made a change"],
  ["filters", "Searching and filtering"],
  ["prices", "Price history"],
  ["inventory", "Inventory: reasons, alerts, stock-outs, daily report"],
  ["collections", "Collections and product details"],
  ["editor", "Editing prices and stock"],
  ["export", "Exporting"],
  ["settings", "Settings"],
  ["faq", "Questions and answers"],
];

export default function Help() {
  const { supportEmail } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Help & user guide">
      {supportEmail && <s-button slot="primary-action" href={`mailto:${supportEmail}`}>Contact support</s-button>}

      <s-section heading="Contents">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))" gap="small">
          {CONTENTS.map(([id, label]) => (
            <s-link key={id} href={`#${id}`}>{label}</s-link>
          ))}
        </s-grid>
      </s-section>

      <s-section heading="Getting started" id="start">
        <s-stack gap="small">
          <s-paragraph>
            Naga Change Log keeps a record of what changes in the store: prices, compare-at prices, costs, stock, product
            details, product status and visibility, collections, discounts, order edits, cancellations, refunds,
            fulfilments and theme changes. Each entry shows the value before, the value after, the difference, when it
            happened and who or what made it.
          </s-paragraph>
          <s-ordered-list>
            <s-list-item>{`Open Home and press Start import. The app records your current catalogue, then imports activity from the ${HISTORY_LABEL}. Keep the page open until both bars are full; this usually takes a few minutes.`}</s-list-item>
            <s-list-item>After that, new changes appear in the Change log within seconds.</s-list-item>
            <s-list-item>Ask staff to make price and stock edits on the Edit prices & stock page, so the log shows their name.</s-list-item>
          </s-ordered-list>
        </s-stack>
      </s-section>

      <s-section heading="Reading the change log" id="log">
        <s-stack gap="small">
          <s-paragraph>Each row is one change, newest first. Times are Cairo time.</s-paragraph>
          <s-unordered-list>
            <s-list-item>Item: the product, collection, discount, order or theme, with variant, SKU and location underneath.</s-list-item>
            <s-list-item>Change: the type (Price, Inventory, Product status…) and the field that changed.</s-list-item>
            <s-list-item>Before and After: the values on each side of the change. A dash means there was no value, or the value isn't available (for example in imported history).</s-list-item>
            <s-list-item>Difference: how much a price or stock level moved. Green is up, red is down.</s-list-item>
            <s-list-item>Who: the person, app, order or Shopify process behind the change.</s-list-item>
          </s-unordered-list>
          <s-paragraph>Click any row to open its details, with a link to the item in Shopify and its other recent changes.</s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Who made a change" id="who">
        <s-stack gap="small">
          <s-paragraph>
            Shopify doesn't tell apps which staff member made an edit on this store's plan. The app shows the most precise
            answer Shopify gives:
          </s-paragraph>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Label</s-table-header>
              <s-table-header listSlot="secondary">Meaning</s-table-header>
            </s-table-header-row>
            <s-table-body>
              <WhoRow tone="success" label="A person's name" text="Made in this app's Edit prices & stock page by that staff member." />
              <WhoRow tone="info" label="Staff (Shopify admin)" text="A staff member made it in the Shopify admin (for example a status change or a new product). Shopify doesn't say which one." />
              <WhoRow tone="warning" label="An app name" text="Made by that app, such as Flow Platform or Bosta Shipping." />
              <WhoRow tone="neutral" label="Order #… / Refund on #…" text="Stock moved because of that order or refund." />
              <WhoRow tone="neutral" label="Customer (online store)" text="Caused by a customer, for example during checkout." />
              <WhoRow tone="caution" label="Staff or app (not reported by Shopify)" text="Shopify sent the change without a source. Price and stock edits made in the regular admin screens usually appear like this." />
              <WhoRow tone="neutral" label="Being identified…" text="A new change still being matched. This takes up to 15 minutes." />
            </s-table-body>
          </s-table>
        </s-stack>
      </s-section>

      <s-section heading="Searching and filtering" id="filters">
        <s-unordered-list>
          <s-list-item>Search finds words in the product name, variant, SKU, the old or new value and the Who label. Use several words to narrow down, for example "jacket black".</s-list-item>
          <s-list-item>Type of change shows only one kind, such as Price or Inventory.</s-list-item>
          <s-list-item>Who shows changes from one person, app or source.</s-list-item>
          <s-list-item>From and To limit the dates. Leave either empty for an open range.</s-list-item>
          <s-list-item>Filters stay in the page address, so you can bookmark a view or share it with a colleague.</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section heading="Price history" id="prices">
        <s-stack gap="small">
          <s-paragraph>
            Prices lists products whose prices changed in the last 30 days, and lets you search any product. Each product page
            shows a chart of price (gold line) and compare-at price (grey dashed line) over time, with green markers where a
            sale started and red markers where it ended, followed by every price change and who made it.
          </s-paragraph>
          <s-paragraph>
            A sale starts when the compare-at price becomes higher than the price, and ends when it no longer is. Variants with
            exactly the same price history are shown as one line; pick other variants from the Variants menu.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Inventory" id="inventory">
        <s-stack gap="small">
          <s-paragraph>Every stock movement is given a reason:</s-paragraph>
          <s-unordered-list>
            <s-list-item>Sale: an order took the stock.</s-list-item>
            <s-list-item>Refund / restock: a refund or a cancelled order put stock back.</s-list-item>
            <s-list-item>Staff correction: a staff member changed it (named when done on the Edit prices & stock page).</s-list-item>
            <s-list-item>App adjustment: another app changed it.</s-list-item>
            <s-list-item>Unexplained: Shopify reported no order, staff member or app. Manual edits in the regular Shopify admin also land here, so it's best to make stock corrections on the Edit prices & stock page.</s-list-item>
          </s-unordered-list>
          <s-paragraph>
            Alerts lists unexplained drops of at least the number of units set in Settings. Stock-outs shows when each variant
            ran out, when it came back and how long it was unavailable. Daily report gives opening stock, units sold, refunds,
            adjustments, unexplained changes and closing stock for each product on a chosen day; all pages can be exported to CSV.
          </s-paragraph>
          <s-paragraph>Stock is tracked from the day the app was installed; Shopify doesn't provide earlier stock history to apps.</s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Collections and product details" id="collections">
        <s-unordered-list>
          <s-list-item>Collections: created or deleted, title, URL, sort order, conditions, visibility, description, theme template, products added or removed, and the order of products in manually sorted collections (with the biggest moves listed).</s-list-item>
          <s-list-item>Products: title, URL, vendor, type, tags, description, images, options (such as sizes and colours), theme template, SEO title and description, custom metafields, variants, SKUs, status and online store visibility.</s-list-item>
          <s-list-item>Collection contents and SEO/metafield tracking start from this update; the first change after that sets the starting point.</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section heading="Editing prices and stock" id="editor">
        <s-stack gap="small">
          <s-paragraph>
            Search for a product by name or SKU, change prices, compare-at prices or stock in the table, then press Save.
            Each saved change is logged under your name and email.
          </s-paragraph>
          <s-unordered-list>
            <s-list-item>Leave Compare-at empty to remove a sale price.</s-list-item>
            <s-list-item>Stock is only saved if it hasn't changed since you opened the product. If someone else changed it, you'll see a message: search again to load the current number.</s-list-item>
            <s-list-item>Stock edits are recorded in Shopify's inventory history as a correction.</s-list-item>
          </s-unordered-list>
        </s-stack>
      </s-section>

      <s-section heading="Exporting" id="export">
        <s-paragraph>
          On the Change log, set the filters you want and press Export CSV. The file opens in Excel, Numbers or Google
          Sheets and includes up to 20,000 rows with the same columns as the log, plus the staff email and where each entry
          came from.
        </s-paragraph>
      </s-section>

      <s-section heading="Settings" id="settings">
        <s-unordered-list>
          <s-list-item>Data & sync: import progress, the last sync, and a Sync now button.</s-list-item>
          <s-list-item>What to record: switch off types of change you don't need.</s-list-item>
          <s-list-item>Hide sources from the log: keep busy apps out of view without losing their records.</s-list-item>
          <s-list-item>History: how long entries are kept.</s-list-item>
          <s-list-item>Help contact: the email shown on this page.</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section heading="Questions and answers" id="faq">
        <s-stack gap="base">
          <Faq q="Why doesn't a price change show who made it?">
            Price and stock edits made in the regular Shopify admin screens aren't reported to apps with a name. Use the
            Edit prices & stock page when the log needs to show the person.
          </Faq>
          <Faq q="Why do older entries have no Before value?">
            {`Before values are recorded from the moment the app was installed. The ${HISTORY_LABEL} of imported history shows what happened and who did it, but Shopify doesn't keep the old values.`}
          </Faq>
          <Faq q="How quickly do changes appear?">
            Price, stock and product edits arrive within seconds. Who made them is filled in within about 15 minutes, while the app is open.
          </Faq>
          <Faq q="I can't find a change I know was made.">
            Check the date filters and whether the source is hidden in Settings, or whether that type of change is switched off.
            Changes made before the imported history period aren't available.
          </Faq>
          <Faq q="Does the app change anything in the store?">
            Only when you save on the Edit prices & stock page. Everything else is read-only.
          </Faq>
          <Faq q="Who can see the log?">
            Staff who can open apps in this store's Shopify admin. The data is stored privately for this store only.
          </Faq>
        </s-stack>
      </s-section>

      {supportEmail && (
        <s-section heading="Still need help?">
          <s-paragraph>
            {"Contact "}
            <s-link href={`mailto:${supportEmail}`}>{supportEmail}</s-link>
            {". Include a screenshot and the entry number from the details page if your question is about a specific change."}
          </s-paragraph>
        </s-section>
      )}
    </s-page>
  );
}

function WhoRow({ tone, label, text }: { tone: "success" | "info" | "warning" | "neutral" | "caution"; label: string; text: string }) {
  return (
    <s-table-row>
      <s-table-cell><s-badge tone={tone}>{label}</s-badge></s-table-cell>
      <s-table-cell>{text}</s-table-cell>
    </s-table-row>
  );
}

function Faq({ q, children }: { q: string; children: React.ReactNode }) {
  return (
    <s-stack gap="small-200">
      <s-text type="strong">{q}</s-text>
      <s-paragraph>{children}</s-paragraph>
    </s-stack>
  );
}
