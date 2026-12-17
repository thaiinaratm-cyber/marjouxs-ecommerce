import { normalizeGa4ClientId, normalizeGa4SessionId } from "@/lib/ga4-identifiers";
import { evaluatePurchaseProductValue } from "@/lib/purchase-value";

export type Ga4PurchaseErrorCode =
  | "ga4_client_id_missing"
  | "ga4_identifiers_invalid"
  | "ga4_payment_unconfirmed"
  | "ga4_payment_timestamp_invalid"
  | "ga4_invalid_order"
  | "ga4_invalid_amounts"
  | "ga4_discount_unresolved"
  | "ga4_order_unavailable"
  | "ga4_timestamp_out_of_window"
  | "ga4_delivery_failed"
  | "ga4_configuration_invalid";

/** Only these diagnostic codes may be persisted; never include order data. */
export class Ga4PurchaseError extends Error {
  constructor(readonly code: Ga4PurchaseErrorCode) {
    super(code);
    this.name = "Ga4PurchaseError";
    Object.setPrototypeOf(this, Ga4PurchaseError.prototype);
  }
}

export type Ga4OrderRow = {
  id: string;
  order_number: string;
  payment_status: string;
  paid_at: string | null;
  subtotal_cents: number;
  shipping_cents: number;
  discount_cents: number;
  total_cents: number;
  ga_client_id: string | null;
  ga_session_id: string | null;
  ecommerce_order_items: Array<{
    product_id: string;
    product_name: string;
    category: string;
    subcategory: string | null;
    material: string | null;
    unit_price_cents: number;
    quantity: number;
    subtotal_cents: number;
  }>;
};

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function paymentTimestampMicros(value: unknown): number {
  // A database timestamptz must carry its timezone; do not use the retry time.
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Ga4PurchaseError("ga4_payment_timestamp_invalid");
  }
  const timestamp = Date.parse(value) * 1000;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Ga4PurchaseError("ga4_payment_timestamp_invalid");
  }
  return timestamp;
}

/** Build from the immutable, server-priced paid-order snapshot only. */
export function buildGa4PurchasePayload(order: Ga4OrderRow) {
  if (order.payment_status !== "paid") {
    throw new Ga4PurchaseError("ga4_payment_unconfirmed");
  }
  const clientId = normalizeGa4ClientId(order.ga_client_id);
  if (!clientId) throw new Ga4PurchaseError("ga4_client_id_missing");

  const sessionId = normalizeGa4SessionId(order.ga_session_id);
  if (order.ga_session_id !== null && !sessionId) {
    throw new Ga4PurchaseError("ga4_identifiers_invalid");
  }
  const timestampMicros = paymentTimestampMicros(order.paid_at);
  if (typeof order.order_number !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(order.order_number)) {
    throw new Ga4PurchaseError("ga4_invalid_order");
  }
  if (!Array.isArray(order.ecommerce_order_items) || order.ecommerce_order_items.length < 1 || order.ecommerce_order_items.length > 200) {
    throw new Ga4PurchaseError("ga4_invalid_order");
  }
  // Adapt the persisted snapshot to the same cents-only calculation used by Ads.
  const revenue = evaluatePurchaseProductValue({
    subtotalCents: order.subtotal_cents,
    shippingCents: order.shipping_cents,
    discountCents: order.discount_cents,
    totalCents: order.total_cents,
    items: order.ecommerce_order_items.map(item => ({
      unitPriceCents: item?.unit_price_cents, quantity: item?.quantity, subtotalCents: item?.subtotal_cents
    }))
  });
  if (!revenue.ok) {
    throw new Ga4PurchaseError(revenue.code === "purchase_discount_unresolved" ? "ga4_discount_unresolved" : "ga4_invalid_amounts");
  }

  for (const item of order.ecommerce_order_items) {
    if (!hasText(item.product_id) || !hasText(item.product_name) || !hasText(item.category) || (item.subcategory !== null && typeof item.subcategory !== "string") || (item.material !== null && typeof item.material !== "string")) {
      throw new Ga4PurchaseError("ga4_invalid_order");
    }
  }

  return {
    client_id: clientId,
    timestamp_micros: timestampMicros,
    events: [
      {
        name: "purchase",
        params: {
          transaction_id: order.order_number,
          currency: revenue.currency,
          value: revenue.value,
          shipping: order.shipping_cents / 100,
          engagement_time_msec: 100,
          ...(sessionId ? { session_id: Number(sessionId) } : {}),
          items: order.ecommerce_order_items.map((item) => ({
            item_id: item.product_id,
            item_name: item.product_name,
            item_category: item.category,
            ...(item.subcategory ? { item_category2: item.subcategory } : {}),
            ...(item.material ? { item_variant: item.material } : {}),
            price: item.unit_price_cents / 100,
            quantity: item.quantity
          }))
        }
      }
    ]
  };
}
