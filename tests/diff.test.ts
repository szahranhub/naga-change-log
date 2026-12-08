import { test } from "node:test";
import assert from "node:assert/strict";
import { diffProductUpdate, diffInventory, normMoney, normTags, type ProductSnap, type VariantSnap } from "../app/lib/diff";
import { classifyEvent, actorFromEvent } from "../app/lib/events";

const prev: ProductSnap = {
  product_id: 1, title: "Denim Jeans", handle: "denim-jeans", vendor: "Naga", product_type: "Pants",
  tags: "denim, men", body_hash: "x", image_count: 3, variant_ids: [11, 12], seeded: true,
};
const pv = new Map<number, VariantSnap>([
  [11, { variant_id: 11, product_id: 1, product_title: "Denim Jeans", variant_title: "32", sku: "MPT-32", price: "899", compare_at_price: null, cost: null, inventory_item_id: 111 }],
  [12, { variant_id: 12, product_id: 1, product_title: "Denim Jeans", variant_title: "34", sku: "MPT-34", price: "899", compare_at_price: "1200", cost: null, inventory_item_id: 112 }],
]);

test("money is normalised", () => {
  assert.equal(normMoney("899.00"), "899");
  assert.equal(normMoney("899.50"), "899.5");
  assert.equal(normMoney("0.00", true), null);
  assert.equal(normMoney(null), null);
  assert.equal(normTags("men, denim"), "denim, men");
  assert.equal(normTags(["men", "denim"]), "denim, men");
});

test("price change is reported with before, after and difference", () => {
  const r = diffProductUpdate(prev, pv, {
    id: 1, title: "Denim Jeans", handle: "denim-jeans", vendor: "Naga", product_type: "Pants", tags: "men, denim",
    body_html: "<p>new</p>", images: [1, 2],
    variants: [
      { id: 11, title: "32", sku: "MPT-32", price: "799.00", compare_at_price: "899.00", inventory_item_id: 111 },
      { id: 12, title: "34", sku: "MPT-34", price: "899.00", compare_at_price: "1200.00", inventory_item_id: 112 },
    ],
  });
  const price = r.changes.find((c) => c.category === "price")!;
  assert.equal(price.oldValue, "899");
  assert.equal(price.newValue, "799");
  assert.equal(price.delta, -100);
  assert.equal(price.matchKey?.keyId, 11);
  const cmp = r.changes.find((c) => c.category === "compare_at_price")!;
  assert.equal(cmp.oldValue, null);
  assert.equal(cmp.newValue, "899");
  // seeded baseline: description and media are not compared yet
  assert.equal(r.changes.length, 2);
  assert.equal(r.next.seeded, false);
});

test("no changes when nothing moved, tags in another order", () => {
  const r = diffProductUpdate({ ...prev, seeded: false, body_hash: null }, pv, {
    id: 1, title: "Denim Jeans", handle: "denim-jeans", vendor: "Naga", product_type: "Pants", tags: "men,denim",
    variants: [
      { id: 11, title: "32", sku: "MPT-32", price: "899.00", compare_at_price: null, inventory_item_id: 111 },
      { id: 12, title: "34", sku: "MPT-34", price: "899", compare_at_price: "1200.00", inventory_item_id: 112 },
    ],
  });
  assert.deepEqual(r.changes, []);
});

test("variant added and removed, title and sku edits", () => {
  const r = diffProductUpdate({ ...prev, seeded: false, body_hash: null, image_count: null }, pv, {
    id: 1, title: "Denim Jeans Slim", handle: "denim-jeans", vendor: "Naga", product_type: "Pants", tags: "denim, men",
    variants: [
      { id: 11, title: "32", sku: "MPT-32-S", price: "899", compare_at_price: null, inventory_item_id: 111 },
      { id: 13, title: "36", sku: "MPT-36", price: "899", compare_at_price: null, inventory_item_id: 113 },
    ],
  });
  const fields = r.changes.map((c) => `${c.category}:${c.action}:${c.field}`).sort();
  assert.deepEqual(fields, ["product:updated:Title", "variant:created:Variant", "variant:deleted:Variant", "variant:updated:SKU"]);
  assert.deepEqual(r.removedVariantIds, [12]);
});

test("first time a product is seen gives a baseline only", () => {
  const r = diffProductUpdate(null, new Map(), { id: 5, title: "New", variants: [{ id: 51, price: "10" }] });
  assert.equal(r.changes.length, 0);
  assert.equal(r.nextVariants[0].price, "10");
});

test("inventory difference", () => {
  assert.equal(diffInventory(10, 7), -3);
  assert.equal(diffInventory(10, 10), null);
  assert.equal(diffInventory(null, 4), null);
});

test("activity records from the real store are classified", () => {
  const status = classifyEvent({
    id: "gid://shopify/BasicEvent/1", action: "status_changed", createdAt: "2026-12-08T13:24:08Z",
    message: 'Online Store changed product status from draft to active: <a href="x">WINTER WATERPROOF JACKET</a>.',
    appTitle: "Shopify Web", attributeToApp: true, attributeToUser: true, subjectType: "PRODUCT",
    subjectId: "gid://shopify/Product/10513411604677",
    arguments: [{ previous_status: "draft", new_status: "active" }, "api_client_id", 1830279],
  }, "live")!;
  assert.equal(status.category, "status");
  assert.equal(status.oldValue, "draft");
  assert.equal(status.newValue, "active");
  assert.equal(status.resourceTitle, "WINTER WATERPROOF JACKET");
  assert.equal(status.resourceId, 10513411604677);
  assert.equal(status.actor.name, "Staff (Shopify admin)");

  const flowTikTok = classifyEvent({
    id: "2", action: "published", createdAt: "", appTitle: "Flow Platform", attributeToApp: true, attributeToUser: false,
    message: 'Flow Platform included a product on TikTok: <a href="x">Denim Jeans (MPT179)</a>.', subjectType: "PRODUCT", subjectId: "9",
  }, "live");
  assert.equal(flowTikTok, null);

  const flowOnline = classifyEvent({
    id: "3", action: "unpublished", createdAt: "", appTitle: "Flow Platform", attributeToApp: true, attributeToUser: false,
    message: 'Flow Platform excluded a product from Online Store: <a href="x">Girls Pant GPT-16w</a>.', subjectType: "PRODUCT", subjectId: "9",
  }, "live")!;
  assert.equal(flowOnline.actor.name, "Flow Platform");
  assert.equal(flowOnline.newValue, "Hidden");

  const mail = classifyEvent({
    id: "4", action: "mail_sent", createdAt: "", appTitle: "Bosta Shipping", attributeToApp: true, attributeToUser: false,
    message: "Bosta Shipping sent a shipment delivered email", subjectType: "ORDER", subjectId: "1",
  }, "backfill");
  assert.equal(mail, null);

  const collection = classifyEvent({
    id: "5", action: "create", createdAt: "", appTitle: "Shopify Claude Connector App", attributeToApp: true, attributeToUser: false,
    message: 'Shopify Claude Connector App created a new collection: <a href="x">Gifts Under 1000 EGP</a>.', subjectType: "COLLECTION", subjectId: "503936385221",
  }, "backfill")!;
  assert.equal(collection.category, "collection");
  assert.equal(collection.actor.name, "Shopify Claude Connector App");
  assert.equal(classifyEvent({ ...collectionEvent(), }, "live"), null);

  assert.equal(actorFromEvent({ appTitle: "Online Store", attributeToApp: true, attributeToUser: false, subjectType: "CUSTOMER" }).type, "customer");
});

function collectionEvent() {
  return {
    id: "6", action: "create", createdAt: "", appTitle: "Shopify Web", attributeToApp: true, attributeToUser: true,
    message: 'Online Store created a new collection: <a href="x">Sale</a>.', subjectType: "COLLECTION", subjectId: "1",
  };
}
