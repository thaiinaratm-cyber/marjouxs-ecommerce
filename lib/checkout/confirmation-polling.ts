import { parseConfirmationOrder } from "@/lib/checkout/confirmation";
import type { PublicOrder } from "@/types/checkout";

export const CONFIRMATION_FAST_POLL_WINDOW_MS = 120_000;
export const CONFIRMATION_SLOW_POLL_INTERVAL_MS = 30_000;
export const CONFIRMATION_POLL_LIMIT_MS = 15 * 60_000;
export const CONFIRMATION_REQUEST_TIMEOUT_MS = 10_000;
export type ConfirmationState = {
  phase: "loading" | "ready" | "invalid" | "temporary_error" | "pending_timeout";
  order: PublicOrder | null;
  refreshing: boolean;
};
export const initialConfirmationState: ConfirmationState = { phase: "loading", order: null, refreshing: true };

// Read-only observer. Financial transitions and event creation never originate here.
export function startConfirmationPolling({ token, onState, initialOrder = null, fetchImplementation = fetch,
  now = () => performance.now() }: {
  token: string; onState: (state: ConfirmationState) => void; initialOrder?: PublicOrder | null;
  fetchImplementation?: typeof fetch; now?: () => number;
}) {
  let stopped = false;
  let order = initialOrder;
  let failures = 0;
  let inFlight = false;
  let resumeRequested = false;
  let nextTimer: ReturnType<typeof setTimeout> | undefined;
  let fastWindowTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelRequest: ((paused?: boolean) => void) | undefined;
  const startedAt = now();
  const browser = typeof window === "undefined" ? undefined : window;
  const page = typeof document === "undefined" ? undefined : document;
  const emit = (phase: ConfirmationState["phase"], refreshing = false) => onState({ phase, order, refreshing });
  const remaining = () => CONFIRMATION_POLL_LIMIT_MS - (now() - startedAt);
  const pendingPhase = () => now() - startedAt < CONFIRMATION_FAST_POLL_WINDOW_MS ? "ready" : "pending_timeout";
  const mayRead = () => page?.hidden !== true && browser?.navigator?.onLine !== false;
  function stop() {
    stopped = true;
    clearTimeout(nextTimer); clearTimeout(fastWindowTimer); clearTimeout(deadlineTimer);
    browser?.removeEventListener?.("focus", observeAvailability);
    browser?.removeEventListener?.("online", observeAvailability);
    browser?.removeEventListener?.("offline", observeAvailability);
    page?.removeEventListener?.("visibilitychange", observeAvailability);
    cancelRequest?.();
  }
  function finish(phase: ConfirmationState["phase"]) { stop(); emit(phase); }

  function observeAvailability() {
    if (stopped) return;
    if (remaining() <= 0) { finish(order?.paymentStatus === "pending" ? "pending_timeout" : "temporary_error"); return; }
    clearTimeout(nextTimer); nextTimer = undefined;
    if (!mayRead()) { cancelRequest?.(true); return; }
    // Resuming during the abort/JSON microtask must not create a second request.
    if (inFlight) { resumeRequested = true; return; }
    void load();
  }

  function scheduleNext() {
    if (stopped || !mayRead()) return;
    const elapsed = now() - startedAt;
    const delay = resumeRequested ? 0 : elapsed >= CONFIRMATION_FAST_POLL_WINDOW_MS
      ? CONFIRMATION_SLOW_POLL_INTERVAL_MS
      : failures ? Math.min(3000 * 2 ** Math.min(failures, 3), 15_000)
        : elapsed < 30_000 ? 3000 : 10_000;
    resumeRequested = false;
    nextTimer = setTimeout(() => { void load(); }, Math.min(delay, Math.max(0, remaining())));
  }

  async function load() {
    if (stopped || inFlight) return;
    if (remaining() <= 0) { finish(order?.paymentStatus === "pending" ? "pending_timeout" : "temporary_error"); return; }
    if (!mayRead()) return;
    inFlight = true;
    resumeRequested = false;
    clearTimeout(nextTimer); nextTimer = undefined;
    const controller = new AbortController();
    let requestPaused = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const interrupted = new Promise<never>((_resolve, reject) => {
      cancelRequest = (paused = false) => {
        requestPaused ||= paused;
        controller.abort(); reject(new Error("confirmation_read_interrupted"));
      };
      timeoutId = setTimeout(cancelRequest, Math.min(CONFIRMATION_REQUEST_TIMEOUT_MS, remaining()));
    });
    try {
      const response = await Promise.race([
        fetchImplementation(`/api/orders/${encodeURIComponent(token)}`, {
          cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal
        }), interrupted
      ]);
      if (stopped) return;
      if (response.status === 404 || response.status === 410) { order = null; finish("invalid"); return; }
      if (!response.ok) throw new Error("confirmation_read_unavailable");
      const body: unknown = await Promise.race([response.json(), interrupted]);
      if (stopped) return;
      const parsed = parseConfirmationOrder(body);
      if (!parsed) throw new Error("confirmation_response_invalid");
      order = parsed; failures = 0;
      if (order.paymentStatus !== "pending") { finish("ready"); return; }
      emit(pendingPhase());
    } catch {
      if (stopped) return;
      if (requestPaused) emit(order?.paymentStatus === "pending" ? pendingPhase() : order ? "ready" : "loading");
      else { failures += 1; emit("temporary_error"); }
    } finally {
      clearTimeout(timeoutId); cancelRequest = undefined; inFlight = false;
    }
    scheduleNext();
  }
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(token)) {
    order = null; finish("invalid"); return stop;
  }
  emit("loading", true);
  browser?.addEventListener?.("focus", observeAvailability);
  browser?.addEventListener?.("online", observeAvailability);
  browser?.addEventListener?.("offline", observeAvailability);
  page?.addEventListener?.("visibilitychange", observeAvailability);
  fastWindowTimer = setTimeout(() => {
    if (!stopped && order?.paymentStatus === "pending") emit("pending_timeout");
  }, CONFIRMATION_FAST_POLL_WINDOW_MS);
  deadlineTimer = setTimeout(() => {
    if (!stopped) finish(order?.paymentStatus === "pending" ? "pending_timeout" : "temporary_error");
  }, CONFIRMATION_POLL_LIMIT_MS);
  void load();
  return stop;
}
