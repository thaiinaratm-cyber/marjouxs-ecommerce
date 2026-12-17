export type PurchaseProductValue =
  | { ok: true; valueCents: number; value: number; currency: "BRL" }
  | { ok: false; code: "purchase_snapshot_invalid" | "purchase_discount_unresolved" };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Merchandise revenue from the server-priced order snapshot only.
 * The caller must independently require a paid order from the authoritative API.
 * No current catalog price, cart amount, URL value, tax or coupon is inferred.
 */
export function evaluatePurchaseProductValue(order: unknown): PurchaseProductValue {
  const invalid = (): PurchaseProductValue => ({ ok: false, code: "purchase_snapshot_invalid" });
  if (!record(order)) return invalid();

  const { subtotalCents, shippingCents, discountCents, totalCents, items } = order;
  if (
    !cents(subtotalCents) || subtotalCents === 0 || !cents(shippingCents) ||
    !cents(discountCents) || !cents(totalCents) || totalCents === 0 ||
    !Array.isArray(items) || items.length < 1 || items.length > 200
  ) return invalid();

  let merchandiseCents = 0;
  for (const item of items) {
    if (!record(item) || !cents(item.unitPriceCents) || !cents(item.subtotalCents) ||
      typeof item.quantity !== "number" || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      return invalid();
    }
    const lineCents = item.unitPriceCents * item.quantity;
    merchandiseCents += lineCents;
    if (!Number.isSafeInteger(lineCents) || lineCents !== item.subtotalCents || !Number.isSafeInteger(merchandiseCents)) {
      return invalid();
    }
  }

  const grossCents = subtotalCents + shippingCents;
  if (!Number.isSafeInteger(grossCents) || merchandiseCents !== subtotalCents || grossCents - discountCents !== totalCents) {
    return invalid();
  }

  // Unit prices already contain catalog promotions. The current order model has
  // no verified allocation of an additional discount between merchandise/freight.
  // Keep the same conservative rule as the pending GA4 purchase correction.
  if (discountCents !== 0) return { ok: false, code: "purchase_discount_unresolved" };

  return { ok: true, valueCents: merchandiseCents, value: merchandiseCents / 100, currency: "BRL" };
}

export function getPurchaseProductValue(order: unknown): number | null {
  const result = evaluatePurchaseProductValue(order);
  return result.ok ? result.value : null;
}
