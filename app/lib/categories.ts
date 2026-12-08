export const PAGE_SIZE = 50;

export const CATEGORIES: Record<string, string> = {
  price: "Price",
  compare_at_price: "Compare-at price",
  cost: "Cost",
  inventory: "Inventory",
  product: "Product details",
  variant: "Variants",
  status: "Product status",
  channel: "Online store visibility",
  collection: "Collections",
  discount: "Discounts",
  shipping: "Shipping",
  order: "Orders",
  theme: "Theme",
  content: "Pages & blog",
  other: "Other",
};


/** One entry standing for every "Order #1234", "Refund on #1234" and "Cancelled order #1234" source. */
export const ORDERS_GROUP = "Orders, refunds & cancellations";
