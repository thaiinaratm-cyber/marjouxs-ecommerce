import { describe, expect, it } from "vitest";
import { evaluatePurchaseProductValue, getPurchaseProductValue } from "@/lib/purchase-value";

function snapshot() {
  return {
    subtotalCents: 50000,
    shippingCents: 2885,
    discountCents: 0,
    totalCents: 52885,
    items: [{ unitPriceCents: 25000, quantity: 2, subtotalCents: 50000 }]
  };
}

const invalid = { ok: false, code: "purchase_snapshot_invalid" };

describe("purchase merchandise revenue from the server snapshot", () => {
  it.each([0, 1, 2885])("excludes freight of %i cents without changing the charge", shippingCents => {
    const order = { ...snapshot(), shippingCents, totalCents: 50000 + shippingCents };
    const before = structuredClone(order);
    expect(evaluatePurchaseProductValue(order)).toEqual({ ok: true, valueCents: 50000, value: 500, currency: "BRL" });
    expect(getPurchaseProductValue(order)).toBe(500);
    expect(order).toEqual(before);
  });

  it("uses net promotional unit prices, quantities and integer cents", () => {
    const order = {
      ...snapshot(), subtotalCents: 3499, shippingCents: 201, totalCents: 3700,
      items: [
        { unitPriceCents: 333, quantity: 3, subtotalCents: 999, originalPriceCents: 500 },
        { unitPriceCents: 1250, quantity: 2, subtotalCents: 2500, originalPriceCents: 2000 }
      ]
    };
    expect(evaluatePurchaseProductValue(order)).toEqual({ ok: true, valueCents: 3499, value: 34.99, currency: "BRL" });
  });

  it("does not round every unit as floating-point currency before summing", () => {
    const order = { ...snapshot(), subtotalCents: 30, shippingCents: 19, totalCents: 49,
      items: [{ unitPriceCents: 10, quantity: 3, subtotalCents: 30 }] };
    expect(getPurchaseProductValue(order)).toBe(0.3);
  });

  it.each([1, 1000, 2885, 50000])("blocks an unallocated order discount of %i cents instead of assuming it applies only to products", discountCents => {
    const order = { ...snapshot(), discountCents, totalCents: 52885 - discountCents };
    expect(evaluatePurchaseProductValue(order)).toEqual({ ok: false, code: "purchase_discount_unresolved" });
    expect(getPurchaseProductValue(order)).toBeNull();
  });

  it("rejects a tax or unexplained charge that is absent from the stored snapshot", () => {
    expect(evaluatePurchaseProductValue({ ...snapshot(), totalCents: 53885 })).toEqual(invalid);
  });

  it.each([null, undefined, 500, "500", [], {}, { totalCents: 52885 }])("does not infer missing snapshot data from %j", order => {
    expect(evaluatePurchaseProductValue(order)).toEqual(invalid);
    expect(getPurchaseProductValue(order)).toBeNull();
  });

  it.each(["subtotalCents", "shippingCents", "discountCents", "totalCents"])("rejects malformed %s without coercion", field => {
    for (const amount of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, undefined, "50000", false]) {
      expect(evaluatePurchaseProductValue({ ...snapshot(), [field]: amount })).toEqual(invalid);
    }
  });

  it.each(["unitPriceCents", "quantity", "subtotalCents"])("rejects malformed item %s without coercion", field => {
    for (const amount of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, undefined, "25000", false]) {
      const order = snapshot();
      order.items = [{ ...order.items[0], [field]: amount }] as typeof order.items;
      expect(evaluatePurchaseProductValue(order)).toEqual(invalid);
    }
  });

  it("rejects zero quantity, zero revenue and an order containing only freight", () => {
    expect(evaluatePurchaseProductValue({ ...snapshot(), items: [{ unitPriceCents: 25000, quantity: 0, subtotalCents: 0 }] })).toEqual(invalid);
    expect(evaluatePurchaseProductValue({ ...snapshot(), totalCents: 0 })).toEqual(invalid);
    expect(evaluatePurchaseProductValue({ ...snapshot(), subtotalCents: 0, totalCents: 2885,
      items: [{ unitPriceCents: 0, quantity: 1, subtotalCents: 0 }] })).toEqual(invalid);
  });

  it("allows a zero-price line alongside positive merchandise without inventing revenue", () => {
    const order = snapshot();
    order.items.push({ unitPriceCents: 0, quantity: 1, subtotalCents: 0 });
    expect(getPurchaseProductValue(order)).toBe(500);
  });

  it.each([
    { items: [{ unitPriceCents: 25000, quantity: 2, subtotalCents: 49999 }] },
    { subtotalCents: 49999, totalCents: 52884 },
    { totalCents: 52884 },
    { items: [null] },
    { items: ["50000"] },
    { items: [] },
    { items: null }
  ])("rejects incompatible totals or line items: %j", changes => {
    expect(evaluatePurchaseProductValue({ ...snapshot(), ...changes })).toEqual(invalid);
  });

  it("rejects overflow during multiplication, item aggregation or addition of freight", () => {
    expect(evaluatePurchaseProductValue({ ...snapshot(),
      items: [{ unitPriceCents: Number.MAX_SAFE_INTEGER, quantity: 2, subtotalCents: Number.MAX_SAFE_INTEGER }] })).toEqual(invalid);
    expect(evaluatePurchaseProductValue({ ...snapshot(), subtotalCents: Number.MAX_SAFE_INTEGER, shippingCents: 0, totalCents: Number.MAX_SAFE_INTEGER,
      items: [
        { unitPriceCents: Number.MAX_SAFE_INTEGER, quantity: 1, subtotalCents: Number.MAX_SAFE_INTEGER },
        { unitPriceCents: 1, quantity: 1, subtotalCents: 1 }
      ] })).toEqual(invalid);
    expect(evaluatePurchaseProductValue({ ...snapshot(), subtotalCents: Number.MAX_SAFE_INTEGER, shippingCents: 1, totalCents: Number.MAX_SAFE_INTEGER,
      items: [{ unitPriceCents: Number.MAX_SAFE_INTEGER, quantity: 1, subtotalCents: Number.MAX_SAFE_INTEGER }] })).toEqual(invalid);
  });

  it("keeps the same 200-item limit as GA4 and never silently truncates a purchase", () => {
    const order = { ...snapshot(), subtotalCents: 200, shippingCents: 0, totalCents: 200,
      items: Array.from({ length: 200 }, () => ({ unitPriceCents: 1, quantity: 1, subtotalCents: 1 })) };
    expect(getPurchaseProductValue(order)).toBe(2);
    order.items.push({ unitPriceCents: 1, quantity: 1, subtotalCents: 1 });
    order.subtotalCents += 1; order.totalCents += 1;
    expect(evaluatePurchaseProductValue(order)).toEqual(invalid);
  });

  it("returns only the amount and currency; never returns customer data, access tokens or engraving", () => {
    const order = { ...snapshot(), customerEmail: "PRIVATE_EMAIL", publicToken: "PRIVATE_TOKEN", transactionId: "PRIVATE_ID",
      items: [{ ...snapshot().items[0], customization: { engraving: "PRIVATE_ENGRAVING" } }] };
    expect(evaluatePurchaseProductValue(order)).toEqual({ ok: true, valueCents: 50000, value: 500, currency: "BRL" });
    expect(JSON.stringify(evaluatePurchaseProductValue({ ...order, discountCents: 100, totalCents: 52785 }))).not.toContain("PRIVATE");
  });

  it("does not mutate a frozen backend snapshot or use unrelated catalog/cart values", () => {
    const order = snapshot();
    Object.freeze(order.items[0]); Object.freeze(order.items); Object.freeze(order);
    expect(getPurchaseProductValue(order)).toBe(500);
    expect(getPurchaseProductValue({ ...order, value: 1, catalogPrice: 1, cartTotal: 1, tax: 10000, coupon: "UNVERIFIED" })).toBe(500);
  });
});
