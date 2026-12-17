import { getGa4ServerConfiguration } from "@/lib/checkout/config";
import { buildGa4PurchasePayload, Ga4PurchaseError, type Ga4OrderRow } from "@/lib/checkout/ga4-purchase";
export { buildGa4PurchasePayload, type Ga4OrderRow } from "@/lib/checkout/ga4-purchase";
import { getSupabaseAdmin } from "@/lib/checkout/supabase";
import { orderNotificationsEnabled, OrderNotificationError } from "@/lib/notifications/order-email";
import { reconcilePaidOrderEvents, sendOrderPaidEmail } from "@/lib/notifications/order-paid";

type ClaimedOutboxEvent = {
  result_id: string;
  result_order_id: string;
  result_event_type: "ga4_purchase" | "erp_financial" | "order.paid";
  result_payload: Record<string, unknown>;
  result_attempt_count: number;
  result_lock_token: string;
};

export async function sendGa4Purchase(orderId: string, fetchImplementation: typeof fetch = fetch) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("ecommerce_orders")
    .select(
      "id, order_number, payment_status, paid_at, subtotal_cents, total_cents, discount_cents, shipping_cents, ga_client_id, ga_session_id, ecommerce_order_items(product_id, product_name, category, subcategory, material, unit_price_cents, quantity, subtotal_cents)"
    )
    .eq("id", orderId)
    .eq("payment_status", "paid")
    .single();

  if (error || !data) {
    throw new Ga4PurchaseError("ga4_order_unavailable");
  }

  const payload = buildGa4PurchasePayload(data as unknown as Ga4OrderRow);
  const nowMicros = Date.now() * 1000;
  // Preserve the payment date; never turn an old retry into a new purchase.
  if (payload.timestamp_micros > nowMicros || payload.timestamp_micros < nowMicros - 72 * 60 * 60 * 1_000_000) {
    throw new Ga4PurchaseError("ga4_timestamp_out_of_window");
  }
  let configuration: ReturnType<typeof getGa4ServerConfiguration>;
  try {
    configuration = getGa4ServerConfiguration();
    if (!/^G-[A-Z0-9]+$/i.test(configuration.measurementId)) throw new Error("invalid_measurement_id");
  } catch {
    throw new Ga4PurchaseError("ga4_configuration_invalid");
  }
  const { measurementId, apiSecret } = configuration;
  try {
    const response = await fetchImplementation(
      `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000)
      }
    );
    if (!response.ok) throw new Error("ga4_http_failure");
  } catch {
    // Never persist request URLs (API secret), provider messages or payloads.
    throw new Ga4PurchaseError("ga4_delivery_failed");
  }
}

async function completeEvent(event: ClaimedOutboxEvent) {
  const { data, error } = await getSupabaseAdmin().rpc("ecommerce_complete_outbox", {
    p_event_id: event.result_id,
    p_lock_token: event.result_lock_token
  });
  if (error || data !== true) {
    throw new Error(error?.message || "Could not complete the outbox event lock");
  }
}

async function failEvent(event: ClaimedOutboxEvent, processingError: unknown) {
  const message = (processingError instanceof OrderNotificationError || processingError instanceof Ga4PurchaseError)
    ? processingError.code : "outbox_processing_failed";
  const { error } = await getSupabaseAdmin().rpc("ecommerce_fail_outbox", {
    p_event_id: event.result_id,
    p_lock_token: event.result_lock_token,
    p_error: message
  });
  if (error) {
    console.error("outbox_failure_release_failed", { code: "outbox_failure_release_failed" });
  }
}

export async function processEcommerceOutbox(batchSize = 5) {
  const supabase = getSupabaseAdmin();
  const emailEnabled = orderNotificationsEnabled();
  if (emailEnabled) {
    try { await reconcilePaidOrderEvents(); }
    catch { console.error("order_paid_notification_failure", { stage: "reconcile", code: "notification_reconciliation_failed" }); }
  }
  const { data, error } = await supabase.rpc("ecommerce_claim_outbox", {
    p_event_types: emailEnabled ? ["ga4_purchase", "order.paid"] : ["ga4_purchase"],
    p_limit: batchSize
  });

  if (error) {
    throw new Error("outbox_claim_failed");
  }

  const events = (Array.isArray(data) ? data : []) as ClaimedOutboxEvent[];
  let processed = 0;
  let failed = 0;

  for (const event of events) {
    try {
      if (event.result_event_type === "order.paid") {
        if (!await sendOrderPaidEmail(event)) throw new OrderNotificationError("notification_disabled");
      } else if (event.result_event_type === "ga4_purchase") {
        await sendGa4Purchase(event.result_order_id);
      } else {
        throw new Error(`Unsupported event type: ${event.result_event_type}`);
      }
      await completeEvent(event);
      processed += 1;
    } catch (processingError) {
      await failEvent(event, processingError);
      failed += 1;
    }
  }

  return { claimed: events.length, processed, failed };
}
