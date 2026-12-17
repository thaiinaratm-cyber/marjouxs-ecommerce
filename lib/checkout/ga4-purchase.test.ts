import { describe, expect, it, vi } from "vitest";
import { getGoogleAdsPurchase } from "@/lib/google-ads";
import { buildGa4PurchasePayload, Ga4PurchaseError, type Ga4OrderRow, type Ga4PurchaseErrorCode } from "@/lib/checkout/ga4-purchase";

const paidAt = "2026-11-23T14:25:00.123Z";

function paidOrder(overrides: Partial<Ga4OrderRow> = {}): Ga4OrderRow {
  return {
    id: "6286374b-35d9-4e59-a536-35b8ca6082fd",
    order_number: "MJ-20261123-000001",
    payment_status: "paid",
    paid_at: paidAt,
    subtotal_cents: 10000,
    shipping_cents: 2000,
    discount_cents: 0,
    total_cents: 12000,
    ga_client_id: "123456.1700000000",
    ga_session_id: "1795443900",
    ecommerce_order_items: [{
      product_id: "anel-ouro-18k",
      product_name: "Anel Ouro 18k",
      category: "Anéis",
      subcategory: "Solitários",
      material: "Ouro 18k",
      unit_price_cents: 10000,
      quantity: 1,
      subtotal_cents: 10000
    }],
    ...overrides
  };
}

function expectDiagnostic(order: Ga4OrderRow, code: Ga4PurchaseErrorCode) {
  try {
    buildGa4PurchasePayload(order);
    expect.fail("Expected a diagnostic instead of a purchase payload");
  } catch (error) {
    expect(error).toBeInstanceOf(Ga4PurchaseError);
    expect(error).toMatchObject({ code, message: code });
  }
}

describe("paid-order GA4 purchase payload", () => {
  it.each([0, 2000])("excludes freight of %i cents from merchandise revenue", (shippingCents) => {
    const payload = buildGa4PurchasePayload(paidOrder({ shipping_cents: shippingCents, total_cents: 10000 + shippingCents }));
    expect(payload.events[0].params).toMatchObject({ value: 100, shipping: shippingCents / 100, currency: "BRL" });
  });

  it("uses net promotional item prices and quantities in the paid snapshot, without a catalog lookup", () => {
    const order = paidOrder({ order_number: "MJ-000123" });
    order.ecommerce_order_items = [
      { ...order.ecommerce_order_items[0], unit_price_cents: 333, quantity: 3, subtotal_cents: 999 },
      { ...order.ecommerce_order_items[0], product_id: "brinco-prata", product_name: "Brinco Prata", unit_price_cents: 1250, quantity: 2, subtotal_cents: 2500 }
    ];
    order.subtotal_cents = 3499;
    order.shipping_cents = 201;
    order.total_cents = 3700;
    const payload = buildGa4PurchasePayload(order);
    expect(payload.events[0].params).toMatchObject({ value: 34.99, shipping: 2.01 });
    const { value, transaction_id, currency } = payload.events[0].params;
    expect(getGoogleAdsPurchase({
      paymentStatus: order.payment_status, orderNumber: order.order_number, paidAt: order.paid_at,
      subtotalCents: 3499, shippingCents: 201, discountCents: 0, totalCents: 3700,
      items: [{ unitPriceCents: 333, quantity: 3, subtotalCents: 999 },
        { unitPriceCents: 1250, quantity: 2, subtotalCents: 2500 }]
    })).toMatchObject({ value, transaction_id, currency });
    expect(payload.events[0].params.items.map(({ price, quantity }) => ({ price, quantity }))).toEqual([
      { price: 3.33, quantity: 3 }, { price: 12.5, quantity: 2 }
    ]);
  });

  it("does not manufacture a coupon or allocate an ambiguous order discount", () => {
    expectDiagnostic(paidOrder({ discount_cents: 1000, total_cents: 11000 }), "ga4_discount_unresolved");
  });

  it.each(["pending", "failed", "canceled", "requires_review", "refunded"])("rejects payment status %s", (paymentStatus) => {
    expectDiagnostic(paidOrder({ payment_status: paymentStatus }), "ga4_payment_unconfirmed");
  });

  it.each([null, "", "customer@example.com", "1", "abc.def", " 123.456 "])("never fabricates a client ID for %j", (clientId) => {
    expectDiagnostic(paidOrder({ ga_client_id: clientId }), "ga4_client_id_missing");
  });

  it("permits a real client ID without session attribution and omits session_id", () => {
    const payload = buildGa4PurchasePayload(paidOrder({ ga_session_id: null }));
    expect(payload.client_id).toBe("123456.1700000000");
    expect(payload.events[0].params).not.toHaveProperty("session_id");
  });

  it.each(["", "0", "-1", "1.5", "s1795443900", "9007199254740992"])("rejects invalid non-null session %j", (sessionId) => {
    expectDiagnostic(paidOrder({ ga_session_id: sessionId }), "ga4_identifiers_invalid");
  });

  it("keeps transaction identity and paid time unchanged across retries", () => {
    const order = paidOrder();
    const before = JSON.stringify(order);
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(Date.parse("2026-11-23T15:00:00Z"));
      const first = buildGa4PurchasePayload(order);
      clock.mockReturnValue(Date.parse("2026-11-25T15:00:00Z"));
      expect(buildGa4PurchasePayload(order)).toEqual(first);
      expect(first.timestamp_micros).toBe(Date.parse(paidAt) * 1000);
      expect(first.events[0].params.transaction_id).toBe(order.order_number);
      expect(first.events[0].params.session_id).toBe(1795443900);
      expect(JSON.stringify(order)).toBe(before);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([null, "", "not-a-date", "2026-11-23", "2026-11-23T14:25:00", "2026-99-23T14:25:00Z"])("rejects missing or ambiguous paid time %j", (paidTime) => {
    expectDiagnostic(paidOrder({ paid_at: paidTime }), "ga4_payment_timestamp_invalid");
  });

  it("accepts the database timezone representation of the same payment timestamp", () => {
    expect(buildGa4PurchasePayload(paidOrder({ paid_at: "2026-11-23T11:25:00.123000-03:00" })).timestamp_micros).toBe(Date.parse(paidAt) * 1000);
  });

  it.each(["", "?token=private", "customer@example.com", "unsafe/order", " ", "x".repeat(65)])("rejects invalid transaction number %j", (orderNumber) => {
    expectDiagnostic(paidOrder({ order_number: orderNumber }), "ga4_invalid_order");
  });

  it.each(["subtotal_cents", "shipping_cents", "discount_cents", "total_cents"] as const)("rejects malformed %s without coercion", (field) => {
    for (const invalid of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, "10000", undefined]) {
      expectDiagnostic(paidOrder({ [field]: invalid } as unknown as Partial<Ga4OrderRow>), "ga4_invalid_amounts");
    }
  });

  it.each(["unit_price_cents", "quantity", "subtotal_cents"] as const)("rejects malformed item %s without coercion", (field) => {
    for (const invalid of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, "10000", undefined]) {
      const order = paidOrder();
      order.ecommerce_order_items[0] = { ...order.ecommerce_order_items[0], [field]: invalid } as Ga4OrderRow["ecommerce_order_items"][number];
      expectDiagnostic(order, "ga4_invalid_amounts");
    }
  });

  it("rejects zero quantities and empty revenue", () => {
    const order = paidOrder();
    order.ecommerce_order_items[0].quantity = 0;
    expectDiagnostic(order, "ga4_invalid_amounts");
    expectDiagnostic(paidOrder({ subtotal_cents: 0, total_cents: 2000 }), "ga4_invalid_amounts");
  });

  it("rejects disagreement between unit prices, line subtotals, order subtotal and payable total", () => {
    const lineMismatch = paidOrder();
    lineMismatch.ecommerce_order_items[0].subtotal_cents = 9999;
    expectDiagnostic(lineMismatch, "ga4_invalid_amounts");
    expectDiagnostic(paidOrder({ subtotal_cents: 9999, total_cents: 11999 }), "ga4_invalid_amounts");
    expectDiagnostic(paidOrder({ total_cents: 11999 }), "ga4_invalid_amounts");
  });

  it("rejects safe operands whose multiplication or addition overflows", () => {
    const order = paidOrder();
    order.ecommerce_order_items[0].unit_price_cents = Number.MAX_SAFE_INTEGER;
    order.ecommerce_order_items[0].quantity = 2;
    expectDiagnostic(order, "ga4_invalid_amounts");
    expectDiagnostic(paidOrder({ subtotal_cents: Number.MAX_SAFE_INTEGER, shipping_cents: 1, total_cents: Number.MAX_SAFE_INTEGER }), "ga4_invalid_amounts");
  });

  it("keeps at most 200 items without silently truncating a purchase", () => {
    const order = paidOrder({ subtotal_cents: 200, shipping_cents: 0, total_cents: 200 });
    order.ecommerce_order_items = Array.from({ length: 200 }, (_, index) => ({ ...order.ecommerce_order_items[0], product_id: `product-${index}`, unit_price_cents: 1, quantity: 1, subtotal_cents: 1 }));
    expect(buildGa4PurchasePayload(order).events[0].params.items).toHaveLength(200);
    order.ecommerce_order_items.push({ ...order.ecommerce_order_items[0] });
    expectDiagnostic(order, "ga4_invalid_order");
    expectDiagnostic(paidOrder({ ecommerce_order_items: [] }), "ga4_invalid_order");
    expectDiagnostic(paidOrder({ ecommerce_order_items: null } as unknown as Partial<Ga4OrderRow>), "ga4_invalid_order");
  });

  it("allows only explicit public product fields and excludes customer, customization and payment secrets", () => {
    const order = {
      ...paidOrder(),
      customer_name: "PRIVATE_CUSTOMER", customer_email: "private@example.com", customer_cpf: "PRIVATE_CPF", customer_phone: "PRIVATE_PHONE", shipping_street: "PRIVATE_ADDRESS", tracking_token: "PRIVATE_TOKEN",
      ecommerce_order_items: [{ ...paidOrder().ecommerce_order_items[0], customization: { engraving: "PRIVATE_ENGRAVING", size: "PRIVATE_SIZE" }, payment_details: "PRIVATE_PROVIDER_DETAILS" }]
    };
    const payload = buildGa4PurchasePayload(order);
    expect(JSON.stringify(payload)).not.toContain("PRIVATE");
    expect(JSON.stringify(payload)).not.toContain("private@example.com");
    expect(Object.keys(payload).sort()).toEqual(["client_id", "events", "timestamp_micros"]);
    expect(Object.keys(payload.events[0].params.items[0]).sort()).toEqual(["item_category", "item_category2", "item_id", "item_name", "item_variant", "price", "quantity"]);
    expect(payload.events[0].params).not.toHaveProperty("tax");
    expect(payload.events[0].params).not.toHaveProperty("coupon");
    expect(payload).not.toHaveProperty("user_id");
  });
});
