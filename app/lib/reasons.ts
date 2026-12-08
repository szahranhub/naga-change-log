// Labels and colours for stock movement reasons (safe for the browser).
export const REASONS: Record<string, { label: string; tone: "success" | "info" | "warning" | "neutral" | "critical" | "caution" }> = {
  sale: { label: "Sale", tone: "neutral" },
  return: { label: "Refund / restock", tone: "success" },
  correction: { label: "Staff correction", tone: "info" },
  app: { label: "App adjustment", tone: "warning" },
  unexplained: { label: "Unexplained", tone: "critical" },
  pending: { label: "Being identified", tone: "neutral" },
};

