import { GOOGLE_ADS_PURCHASE_DESTINATION } from "@/lib/google-tag";
import { observeGoogleAdsPurchase } from "@/lib/google-ads-delivery";
import { evaluatePurchaseProductValue } from "@/lib/purchase-value";

export type GoogleAdsPurchase = {
  send_to: typeof GOOGLE_ADS_PURCHASE_DESTINATION;
  value: number;
  currency: "BRL";
  transaction_id: string;
};

// Only the current successful order API/server response may supply this snapshot.
export function getGoogleAdsPurchase(order: unknown): GoogleAdsPurchase | null {
  if (!order || typeof order !== "object") return null;
  const data = order as Record<string, unknown>;
  if (data.paymentStatus !== "paid" || typeof data.paidAt !== "string" ||
      !Number.isFinite(Date.parse(data.paidAt)) || typeof data.orderNumber !== "string" ||
      !/^MJ-\d{6,}$/.test(data.orderNumber)) return null;
  const products = evaluatePurchaseProductValue(data);
  if (!products.ok) return null;
  return { send_to: GOOGLE_ADS_PURCHASE_DESTINATION, value: products.value,
    currency: "BRL", transaction_id: data.orderNumber };
}

export function trackGoogleAdsPurchaseWhenReady(order: unknown): () => void {
  const purchase = getGoogleAdsPurchase(order);
  if (!purchase || !order || typeof order !== "object") return () => {};
  const data = order as Record<string, unknown>;
  return observeGoogleAdsPurchase(purchase, { createdAt: data.createdAt, paidAt: data.paidAt });
}
