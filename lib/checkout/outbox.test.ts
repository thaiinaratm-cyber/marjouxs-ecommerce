import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { buildGa4PurchasePayload, type Ga4OrderRow } from "@/lib/checkout/outbox";

describe("GA4 purchase payload", () => {
  it("exclui frete de value e preserva shipping separado sem item de frete", () => {
    const payload = buildGa4PurchasePayload({ id: "fixture", order_number: "MJ-000001", total_cents: 52885,
      payment_status: "paid", paid_at: "2026-11-24T12:00:00Z", subtotal_cents: 50000, discount_cents: 0,
      shipping_cents: 2885, ga_client_id: "123.456", ga_session_id: null,
      ecommerce_order_items: [{ product_id: "fixture", product_name: "Peça", category: "Anéis",
        subcategory: null, material: null, unit_price_cents: 50000, quantity: 1, subtotal_cents: 50000 }] });
    expect(payload.events[0].params).toMatchObject({ value: 500, shipping: 28.85 });
    expect(payload.events[0].params.items).toHaveLength(1);
  });
  it("envia somente dados comerciais, sem PII ou gravações", () => {
    const order = {
      id: "00000000-0000-4000-8000-000000000001",
      order_number: "MJ-000001",
      payment_status: "paid", paid_at: "2026-11-24T12:00:00Z", subtotal_cents: 320000, discount_cents: 0,
      total_cents: 320000,
      shipping_cents: 0,
      ga_client_id: "123.456",
      ga_session_id: "1780000000",
      customer_name: "Não deve sair",
      ecommerce_order_items: [
        {
          product_id: "aliancas-em-ouro-18k-tradicional",
          product_name: "Alianças em Ouro 18k Tradicional",
          category: "Alianças",
          subcategory: "Alianças Ouro 18k",
          material: "Ouro 18k",
          unit_price_cents: 320000,
          subtotal_cents: 320000,
          quantity: 1,
          customization: { ring1: { engraving: "João ♥ Maria" } }
        }
      ]
    } as unknown as Ga4OrderRow;

    const serialized = JSON.stringify(buildGa4PurchasePayload(order));

    expect(serialized).toContain("MJ-000001");
    expect(serialized).not.toContain("Não deve sair");
    expect(serialized).not.toContain("João");
    expect(serialized).not.toContain("engraving");
  });
});
