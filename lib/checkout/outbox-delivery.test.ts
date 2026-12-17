import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/checkout/supabase", () => ({ getSupabaseAdmin: () => mocks }));
import { processEcommerceOutbox, sendGa4Purchase, type Ga4OrderRow } from "@/lib/checkout/outbox";

const paidAt = "2026-11-24T12:00:00.000Z";
const now = Date.parse("2026-11-24T12:05:00.000Z");
const event = { result_id: "event-1", result_order_id: "order-1", result_event_type: "ga4_purchase",
  result_payload: {}, result_attempt_count: 1, result_lock_token: "lock-1" };

function fixture(): Ga4OrderRow {
  return { id: "order-1", order_number: "MJ-000001", payment_status: "paid", paid_at: paidAt,
    subtotal_cents: 50000, total_cents: 52885, discount_cents: 0, shipping_cents: 2885,
    ga_client_id: "123.456", ga_session_id: "1795521600",
    ecommerce_order_items: [{ product_id: "fixture", product_name: "Peça", category: "Anéis",
      subcategory: null, material: null, unit_price_cents: 25000, quantity: 2, subtotal_cents: 50000 }] };
}

describe("GA4 outbox: entrega, falhas e tentativas", () => {
  let order: Ga4OrderRow | null;
  let lookupError: unknown;
  let pending: typeof event[];
  let select: ReturnType<typeof vi.fn>;
  let eq: ReturnType<typeof vi.fn>;
  let fetcher: ReturnType<typeof vi.fn>;
  const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name);
  const posted = (index = 0) => JSON.parse(fetcher.mock.calls[index][1].body as string);

  beforeEach(() => {
    vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now);
    vi.stubEnv("ORDER_NOTIFICATIONS_ENABLED", "false");
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-PKW7PX2BWK");
    vi.stubEnv("GA4_API_SECRET", "test-only-secret");
    order = fixture(); lookupError = null; pending = [{ ...event }];
    select = vi.fn(); eq = vi.fn();
    const query = { select, eq, single: async () => ({ data: order, error: lookupError }) };
    select.mockReturnValue(query); eq.mockReturnValue(query); mocks.from.mockReturnValue(query);
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "ecommerce_claim_outbox") return { data: pending.splice(0), error: null };
      return { data: true, error: null };
    });
    fetcher = vi.fn().mockImplementation(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("lê apenas pedido pago e envia snapshot, excluindo frete do value", async () => {
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 1, failed: 0 });
    expect(mocks.from).toHaveBeenCalledWith("ecommerce_orders");
    expect(eq.mock.calls).toEqual([["id", "order-1"], ["payment_status", "paid"]]);
    expect(select.mock.calls[0][0]).toContain("subtotal_cents");
    expect(select.mock.calls[0][0]).not.toMatch(/customer|token|cpf|email|customization/);
    const url = new URL(fetcher.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe("https://www.google-analytics.com/mp/collect");
    expect(url.searchParams.get("measurement_id")).toBe("G-PKW7PX2BWK");
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "POST", headers: { "Content-Type": "application/json" } });
    expect(posted()).toMatchObject({ client_id: "123.456", timestamp_micros: Date.parse(paidAt) * 1000,
      events: [{ name: "purchase", params: { transaction_id: "MJ-000001", currency: "BRL", value: 500, shipping: 28.85 } }] });
    expect(rpcCalls("ecommerce_complete_outbox")).toEqual([["ecommerce_complete_outbox", { p_event_id: "event-1", p_lock_token: "lock-1" }]]);
    expect(rpcCalls("ecommerce_fail_outbox")).toHaveLength(0);
  });

  it.each([
    ["client ausente/negado", { ga_client_id: null }, "ga4_client_id_missing"],
    ["client inválido", { ga_client_id: "private-order-token" }, "ga4_client_id_missing"],
    ["pagamento pendente", { payment_status: "pending" }, "ga4_payment_unconfirmed"],
    ["snapshot divergente", { total_cents: 52886 }, "ga4_invalid_amounts"],
    ["cupom sem alocação", { discount_cents: 100, total_cents: 52785 }, "ga4_discount_unresolved"],
    ["pagamento histórico", { paid_at: "2026-11-20T12:00:00Z" }, "ga4_timestamp_out_of_window"],
    ["pagamento futuro", { paid_at: "2026-11-25T12:00:00Z" }, "ga4_timestamp_out_of_window"]
  ])("preserva %s como falha diagnosticável, nunca entregue", async (_label, changes, code) => {
    order = { ...fixture(), ...changes };
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 0, failed: 1 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(rpcCalls("ecommerce_complete_outbox")).toHaveLength(0);
    expect(rpcCalls("ecommerce_fail_outbox")).toEqual([["ecommerce_fail_outbox", {
      p_event_id: "event-1", p_lock_token: "lock-1", p_error: code
    }]]);
  });

  it("sem session_id envia somente client_id real, sem inventar sessão", async () => {
    order!.ga_session_id = null;
    await sendGa4Purchase("order-1");
    expect(posted().events[0].params).not.toHaveProperty("session_id");
    expect(posted().client_id).toBe("123.456");
  });
  it.each([null, { message: "private-db-error" }])("pedido indisponível não expõe erro interno", async (error) => {
    order = null; lookupError = error;
    await processEcommerceOutbox();
    expect(fetcher).not.toHaveBeenCalled();
    expect(rpcCalls("ecommerce_fail_outbox")[0][1].p_error).toBe("ga4_order_unavailable");
  });
  it.each(["", "AW-18482833340"])("configuração GA4 inválida '%s' não entrega evento", async (id) => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", id);
    await processEcommerceOutbox();
    expect(fetcher).not.toHaveBeenCalled();
    expect(rpcCalls("ecommerce_fail_outbox")[0][1].p_error).toBe("ga4_configuration_invalid");
  });
  it("segredo ausente não entrega nem remove o evento", async () => {
    vi.stubEnv("GA4_API_SECRET", "");
    await processEcommerceOutbox();
    expect(fetcher).not.toHaveBeenCalled();
    expect(rpcCalls("ecommerce_complete_outbox")).toHaveLength(0);
    expect(rpcCalls("ecommerce_fail_outbox")[0][1].p_error).toBe("ga4_configuration_invalid");
  });

  it.each(["http", "network", "timeout"])("falha %s permite retry com identidade e data estáveis", async (failure) => {
    if (failure === "http") fetcher.mockResolvedValueOnce(new Response("private-provider-body", { status: 503 }));
    else fetcher.mockRejectedValueOnce(new Error(failure + " https://example.invalid/?api_secret=private-secret"));
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 0, failed: 1 });
    expect(rpcCalls("ecommerce_complete_outbox")).toHaveLength(0);
    expect(rpcCalls("ecommerce_fail_outbox")[0][1].p_error).toBe("ga4_delivery_failed");
    vi.setSystemTime(now + 300_000);
    pending = [{ ...event, result_attempt_count: 2, result_lock_token: "lock-2" }];
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 1, failed: 0 });
    expect(posted(1)).toEqual(posted(0));
    expect(rpcCalls("ecommerce_complete_outbox")[0][1].p_lock_token).toBe("lock-2");
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toMatch(/api_secret|private-secret|private-provider/);
  });
  it("timeout HTTP tem sinal de abort em 10s e não completa evento", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetcher.mockRejectedValueOnce(new DOMException("The operation was aborted", "TimeoutError"));
    await processEcommerceOutbox();
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetcher.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(rpcCalls("ecommerce_complete_outbox")).toHaveLength(0);
  });
  it("evento entregue não é reenviado por lote vazio", async () => {
    await processEcommerceOutbox();
    expect(await processEcommerceOutbox()).toEqual({ claimed: 0, processed: 0, failed: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("cada worker processa somente eventos que recebeu no claim", async () => {
    const results = await Promise.all([processEcommerceOutbox(), processEcommerceOutbox()]);
    expect(results).toContainEqual({ claimed: 1, processed: 1, failed: 0 });
    expect(results).toContainEqual({ claimed: 0, processed: 0, failed: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("ack perdido após envio não é concluído e retry mantém identidade", async () => {
    const original = mocks.rpc.getMockImplementation()!;
    let rejectComplete = true;
    mocks.rpc.mockImplementation(async (...args: unknown[]) => {
      if (args[0] === "ecommerce_complete_outbox" && rejectComplete) return { data: false, error: null };
      return original(...args);
    });
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 0, failed: 1 });
    expect(rpcCalls("ecommerce_fail_outbox")).toHaveLength(1);
    rejectComplete = false; pending = [{ ...event, result_attempt_count: 2, result_lock_token: "lock-2" }];
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 1, failed: 0 });
    expect(posted(1)).toEqual(posted(0));
  });
  it("falha ao liberar lock não expõe dados privados nem completa", async () => {
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (...args: unknown[]) => args[0] === "ecommerce_fail_outbox"
      ? { error: { message: "private-db-secret" } } : original(...args));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    order!.ga_client_id = null;
    expect(await processEcommerceOutbox()).toEqual({ claimed: 1, processed: 0, failed: 1 });
    expect(rpcCalls("ecommerce_complete_outbox")).toHaveLength(0);
    expect(log).toHaveBeenCalledWith("outbox_failure_release_failed", { code: "outbox_failure_release_failed" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-db-secret");
  });
});
