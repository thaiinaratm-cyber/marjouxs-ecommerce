import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const destination = "AW-18482833340/t-gCCNS624odELzPpu1E";
const now = Date.parse("2026-12-12T12:00:00.000Z");
const confirmedOrder = {
  paymentStatus: "paid",
  createdAt: "2026-12-12T11:30:00.000Z",
  paidAt: "2026-12-12T11:59:00.000Z",
  subtotalCents: 360000, shippingCents: 1499, discountCents: 0, totalCents: 361499,
  items: [{ unitPriceCents: 120000, quantity: 3, subtotalCents: 360000 }],
  orderNumber: "MJ-000123",
  shippingAddress: { street: "Private address" },
  customerEmail: "private@example.com", publicToken: "private-token"
};
const key = `marjouxs-google-ads-purchase:v2:${destination}:${confirmedOrder.orderNumber}`;
const legacyKey = `marjouxs-google-ads-purchase:${destination}:${confirmedOrder.orderNumber}`;
let ads: typeof import("@/lib/google-ads");
let events: ReturnType<typeof vi.fn>;
let stored: Map<string, string>;
let storageApi: { getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };
let browserNavigator: { onLine: boolean; locks?: { request: ReturnType<typeof vi.fn> } };
let browserDocument: EventTarget & { visibilityState: string; referrer: string };
let disposers: Array<() => void>;

function observe(...args: [] | [unknown]) {
  const order = args.length ? args[0] : confirmedOrder;
  const stop = ads.trackGoogleAdsPurchaseWhenReady(order);
  disposers.push(stop);
  return stop;
}
function record() { return JSON.parse(stored.get(key) ?? "null"); }
function callback(call = 0) { return events.mock.calls[call][2].event_callback as () => void; }
async function flush() { await vi.advanceTimersByTimeAsync(0); }
function dispatchStorage(changedKey: string | null) {
  window.dispatchEvent(Object.assign(new Event("storage"), { key: changedKey }));
}

beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(now); vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_V2_START_AT", "2026-12-12T00:00:00.000Z");
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED", "true");
  disposers = []; events = vi.fn(); stored = new Map();
  storageApi = {
    getItem: vi.fn((name: string) => stored.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => { stored.set(name, value); }),
    removeItem: vi.fn((name: string) => { stored.delete(name); })
  };
  browserNavigator = { onLine: true };
  browserDocument = Object.assign(new EventTarget(), {
    visibilityState: "visible", referrer: "https://checkout.infinitepay.io/?token=private"
  });
  vi.stubGlobal("document", browserDocument);
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location: { href: "https://marjouxsjoias.com.br/pedido/confirmacao?token=private&value=1&transaction_id=fake&gclid=click&gbraid=braid&wbraid=web" },
    navigator: browserNavigator, dataLayer: [],
    marjouxsGoogleTagReady: true, gtag: events, localStorage: storageApi
  }));
  ads = await import("@/lib/google-ads");
});

afterEach(() => {
  disposers.forEach(stop => stop());
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

describe("Google Ads: trusted purchase payload", () => {
  it("uses paid backend merchandise, fixed BRL and stable ID; excludes freight and private fields", async () => {
    expect(ads.getGoogleAdsPurchase(confirmedOrder)).toEqual({
      send_to: destination, value: 3600, currency: "BRL", transaction_id: "MJ-000123"
    });
    observe(); await flush();
    expect(events).toHaveBeenCalledWith("event", "conversion", {
      send_to: destination, value: 3600, currency: "BRL", transaction_id: "MJ-000123",
      page_location: "https://marjouxsjoias.com.br/pedido/confirmacao?gclid=click&gbraid=braid&wbraid=web",
      page_referrer: "https://checkout.infinitepay.io/", event_timeout: 2000,
      event_callback: expect.any(Function)
    });
    expect(JSON.stringify(events.mock.calls)).not.toMatch(/private|new_customer|user_data|shippingAddress/);
    expect(JSON.stringify(Array.from(stored.values()))).not.toMatch(/private|click|MJ-/);
  });

  it("preserves promotional net unit prices and cent precision without a catalog lookup", () => {
    expect(ads.getGoogleAdsPurchase({ ...confirmedOrder,
      subtotalCents: 29999, totalCents: 31498,
      items: [{ unitPriceCents: 29999, quantity: 1, subtotalCents: 29999 }]
    })?.value).toBe(299.99);
  });

  it("withholds unallocated additional discounts rather than inventing merchandise revenue", async () => {
    const order = { ...confirmedOrder, discountCents: 1000, totalCents: 360499 };
    expect(ads.getGoogleAdsPurchase(order)).toBeNull();
    observe(order); await flush(); expect(events).not.toHaveBeenCalled();
  });

  it.each([
    null, undefined, {},
    { ...confirmedOrder, paymentStatus: "pending" },
    { ...confirmedOrder, paymentStatus: "failed" },
    { ...confirmedOrder, paymentStatus: "requires_review" },
    { ...confirmedOrder, paidAt: null },
    { ...confirmedOrder, paidAt: "invalid" },
    { ...confirmedOrder, totalCents: 1 },
    { ...confirmedOrder, totalCents: "361499" },
    { ...confirmedOrder, items: [] },
    { ...confirmedOrder, orderNumber: "" },
    { ...confirmedOrder, orderNumber: "fake@example.com" },
    { ...confirmedOrder, orderNumber: "MJ-1" }
  ])("does not emit an unconfirmed or invalid snapshot: %j", async order => {
    expect(ads.getGoogleAdsPurchase(order)).toBeNull();
    observe(order); window.dispatchEvent(new Event("marjouxs:google-tag-ready")); await flush();
    expect(events).not.toHaveBeenCalled(); expect(stored.size).toBe(0);
  });

  it("ignores forged URL amounts/IDs and waits for the paid API snapshot", async () => {
    window.location.href += "&paymentStatus=paid&paidAt=2026-12-12";
    observe({ ...confirmedOrder, paymentStatus: "pending" }); await flush();
    expect(events).not.toHaveBeenCalled();
    observe(); await flush();
    expect(events.mock.calls[0][2]).toMatchObject({ value: 3600, transaction_id: "MJ-000123" });
  });
});

describe("Google Ads: attempts and bounded recovery", () => {
  it("records an attempt, never a delivery, merely because gtag was called", async () => {
    observe(); await flush(); expect(events).toHaveBeenCalledOnce();
    expect(record()).toMatchObject({ version: 2, state: "attempted", attempts: 1, nextAttemptAt: now + 30000 });
    expect(stored.has(legacyKey)).toBe(false);
  });

  it("records callback processing evidence and does not resend it on refresh", async () => {
    const stop = observe(); await flush(); callback()(); stop();
    expect(record().state).toBe("callback_observed");
    vi.resetModules(); ads = await import("@/lib/google-ads"); observe();
    await vi.advanceTimersByTimeAsync(600000); expect(events).toHaveBeenCalledOnce();
  });

  it("bounds missing-callback retries to three with cooldowns and the same transaction ID", async () => {
    observe(); await flush();
    await vi.advanceTimersByTimeAsync(29999); expect(events).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1); expect(events).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(299999); expect(events).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); expect(events).toHaveBeenCalledTimes(3);
    expect(record()).toMatchObject({ state: "exhausted", attempts: 3 });
    await vi.advanceTimersByTimeAsync(600000); expect(events).toHaveBeenCalledTimes(3);
    expect(new Set(events.mock.calls.map(call => call[2].transaction_id))).toEqual(new Set(["MJ-000123"]));
  });

  it("allows the third attempt's timely callback, without interpreting it as a receipt", async () => {
    observe(); await vi.advanceTimersByTimeAsync(330000);
    callback(2)(); expect(record().state).toBe("callback_observed");
    await vi.advanceTimersByTimeAsync(10000); expect(events).toHaveBeenCalledTimes(3);
  });

  it("ignores a callback belonging to an older attempt after the next attempt started", async () => {
    observe(); await vi.advanceTimersByTimeAsync(30000);
    callback(0)(); expect(record()).toMatchObject({ state: "attempted", attempts: 2 });
    callback(1)(); expect(record().state).toBe("callback_observed");
  });

  it("gtag exceptions preserve retryable attempts and never propagate into checkout", async () => {
    events.mockImplementation(() => { throw new Error("provider secret text"); });
    observe(); await flush(); expect(record().state).toBe("attempted");
    await vi.advanceTimersByTimeAsync(330000);
    expect(events).toHaveBeenCalledTimes(3); expect(record().state).toBe("exhausted");
    expect(JSON.stringify(Array.from(stored.values()))).not.toContain("provider secret text");
  });

  it("recovers after closing/reopening only when the persisted cooldown has passed", async () => {
    const stop = observe(); await flush(); stop();
    await vi.advanceTimersByTimeAsync(15000);
    vi.resetModules(); ads = await import("@/lib/google-ads"); observe(); await flush();
    expect(events).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15000); expect(events).toHaveBeenCalledTimes(2);
    callback(1)(); expect(record()).toMatchObject({ attempts: 2, state: "callback_observed" });
  });

  it("does not execute timers or callbacks after disposal", async () => {
    const stop = observe(); await flush(); stop(); callback()();
    await vi.advanceTimersByTimeAsync(900000);
    expect(events).toHaveBeenCalledOnce(); expect(record().state).toBe("attempted");
  });

  it("does not replay exhausted attempts when revisiting the order", async () => {
    const stop = observe(); await vi.advanceTimersByTimeAsync(335000); stop();
    vi.resetModules(); ads = await import("@/lib/google-ads"); observe(); await flush();
    expect(events).toHaveBeenCalledTimes(3);
  });

  it("waits for a late tag but stops observing after the finite 15-minute window", async () => {
    window.marjouxsGoogleTagReady = false; observe(); await vi.advanceTimersByTimeAsync(125000);
    expect(events).not.toHaveBeenCalled(); expect(stored.size).toBe(0);
    window.marjouxsGoogleTagReady = true; window.dispatchEvent(new Event("marjouxs:google-tag-ready")); await flush();
    expect(events).toHaveBeenCalledOnce(); callback()();
    window.marjouxsGoogleTagReady = false; observe({ ...confirmedOrder, orderNumber: "MJ-000124" });
    await vi.advanceTimersByTimeAsync(900000);
    window.marjouxsGoogleTagReady = true; window.dispatchEvent(new Event("marjouxs:google-tag-ready")); await flush();
    expect(events).toHaveBeenCalledOnce();
  });

  it("waits offline/hidden and recovers after visibility and network return", async () => {
    browserNavigator.onLine = false; browserDocument.visibilityState = "hidden";
    observe(); await vi.advanceTimersByTimeAsync(120000);
    expect(events).not.toHaveBeenCalled(); expect(stored.size).toBe(0);
    browserNavigator.onLine = true; window.dispatchEvent(new Event("online")); await flush();
    expect(events).not.toHaveBeenCalled();
    browserDocument.visibilityState = "visible"; document.dispatchEvent(new Event("visibilitychange")); await flush();
    expect(events).toHaveBeenCalledOnce();
  });

  it("pauses offline retries and resumes without resetting the attempt count", async () => {
    observe(); await flush(); browserNavigator.onLine = false;
    await vi.advanceTimersByTimeAsync(60000); expect(events).toHaveBeenCalledOnce();
    browserNavigator.onLine = true; window.dispatchEvent(new Event("online")); await flush();
    expect(events).toHaveBeenCalledTimes(2); expect(record().attempts).toBe(2);
  });

  it("does not execute on the server or when ready has no gtag function", async () => {
    window.gtag = undefined; observe(); await flush(); expect(events).not.toHaveBeenCalled();
    disposers.forEach(stop => stop()); disposers = []; vi.stubGlobal("window", undefined);
    expect(() => ads.trackGoogleAdsPurchaseWhenReady(confirmedOrder)()).not.toThrow();
  });
});

describe("Google Ads: historical replay and consent boundaries", () => {
  it.each([
    { createdAt: "2026-12-11T23:59:59.999Z" }, { createdAt: "invalid" }, { createdAt: undefined },
    { paidAt: "2026-12-12T12:00:00.001Z" }, { paidAt: "2026-12-12T11:29:59.999Z" }
  ])("does not replay an ineligible creation/payment date: %j", async dates => {
    observe({ ...confirmedOrder, ...dates }); await flush();
    expect(events).not.toHaveBeenCalled(); expect(stored.size).toBe(0);
  });

  it.each(["", "invalid", "2026-12-12T00:00:00"])("requires a valid activation timezone: %s", async cutoff => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_V2_START_AT", cutoff);
    observe(); await flush(); expect(events).not.toHaveBeenCalled();
  });

  it("honors the release kill switch", async () => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED", "false"); observe(); await flush(); expect(events).not.toHaveBeenCalled();
  });

  it("accepts the activation boundary but stops at the 24-hour payment boundary", async () => {
    observe({ ...confirmedOrder, createdAt: "2026-12-12T00:00:00.000Z" }); await flush(); expect(events).toHaveBeenCalledOnce();
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_V2_START_AT", "2026-12-01T00:00:00Z");
    observe({ ...confirmedOrder, orderNumber: "MJ-000124", createdAt: "2026-12-11T11:00:00Z", paidAt: "2026-12-11T12:00:00Z" });
    await flush(); expect(events).toHaveBeenCalledOnce();
  });

  it("never replays legacy records, including after a module reload", async () => {
    stored.set(legacyKey, "1"); observe(); await flush();
    vi.resetModules(); ads = await import("@/lib/google-ads"); observe(); await flush();
    expect(events).not.toHaveBeenCalled(); expect(stored.has(key)).toBe(false);
  });

  it.each(["ad_storage", "ad_user_data"])("blocks explicit %s denial without consuming attempts", async field => {
    window.dataLayer.push(["consent", "default", { [field]: "denied" }]); observe(); await vi.advanceTimersByTimeAsync(60000);
    expect(events).not.toHaveBeenCalled(); expect(stored.size).toBe(0);
    window.dataLayer.push(["consent", "update", { [field]: "granted" }]);
    window.dispatchEvent(new Event("marjouxs:consent-changed")); await flush(); expect(events).toHaveBeenCalledOnce();
  });

  it("does not mark a callback or retry after consent revocation", async () => {
    observe(); await flush(); window.dataLayer.push(["consent", "update", { ad_storage: "denied" }]);
    callback()(); await vi.advanceTimersByTimeAsync(60000);
    expect(events).toHaveBeenCalledOnce(); expect(record().state).toBe("attempted");
  });

  it("recovers from late consent on the bounded timer without a custom event", async () => {
    window.dataLayer.push(["consent", "default", { ad_storage: "denied" }]); observe(); await flush();
    window.dataLayer.push(["consent", "update", { ad_storage: "granted" }]);
    await vi.advanceTimersByTimeAsync(5000); expect(events).toHaveBeenCalledOnce();
  });
});

describe("Google Ads: storage, locks and concurrent observers", () => {
  it("protects rerenders and distinct page module memories using the shared record", async () => {
    let queue: Promise<unknown> = Promise.resolve();
    browserNavigator.locks = { request: vi.fn((_name, _options, run: () => unknown) => {
      queue = queue.then(run); return queue;
    }) };
    vi.resetModules(); const secondTab = await import("@/lib/google-ads");
    observe(); disposers.push(secondTab.trackGoogleAdsPurchaseWhenReady(confirmedOrder)); observe(); await flush();
    expect(events).toHaveBeenCalledOnce();
    callback()(); await vi.advanceTimersByTimeAsync(35000); expect(events).toHaveBeenCalledOnce();
    observe({ ...confirmedOrder, orderNumber: "MJ-000124" }); await flush(); expect(events).toHaveBeenCalledTimes(2);
  });

  it("falls back safely when Web Locks rejects", async () => {
    browserNavigator.locks = { request: vi.fn().mockRejectedValue(new Error("locks unavailable")) };
    observe(); await flush(); expect(events).toHaveBeenCalledOnce(); expect(record().state).toBe("attempted");
    expect(stored.has(key + ":lease")).toBe(false);
  });

  it("falls back when reading navigator.locks itself throws", async () => {
    Object.defineProperty(browserNavigator, "locks", { get: () => { throw new Error("denied"); } });
    observe(); await flush(); expect(events).toHaveBeenCalledOnce();
  });

  it("times out a stuck Web Lock and ignores its late callback after fallback", async () => {
    let late!: () => unknown;
    browserNavigator.locks = { request: vi.fn((_name, _options, run: () => unknown) => {
      late = run; return new Promise(() => {});
    }) };
    observe(); await vi.advanceTimersByTimeAsync(999); expect(events).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(events).toHaveBeenCalledOnce();
    late(); await flush(); expect(events).toHaveBeenCalledOnce();
  });

  it("aborts pending Web Locks on disposal and cannot emit from a late callback", async () => {
    let late!: () => unknown; let signal!: AbortSignal;
    browserNavigator.locks = { request: vi.fn((_name, options: { signal: AbortSignal }, run: () => unknown) => {
      late = run; signal = options.signal; return new Promise(() => {});
    }) };
    const stop = observe(); stop(); expect(signal.aborted).toBe(true); late();
    await vi.advanceTimersByTimeAsync(2000); expect(events).not.toHaveBeenCalled(); expect(stored.size).toBe(0);
  });

  it("keeps same-page dedup when localStorage operations are blocked", async () => {
    storageApi.getItem.mockImplementation(() => { throw new Error("blocked"); });
    storageApi.setItem.mockImplementation(() => { throw new Error("blocked"); });
    observe(); observe(); await flush(); expect(events).toHaveBeenCalledOnce();
    callback()(); observe(); await flush(); expect(events).toHaveBeenCalledOnce();
  });

  it("survives a localStorage property getter failure without throwing into the page", async () => {
    Object.defineProperty(window, "localStorage", { configurable: true, get: () => { throw new Error("denied"); } });
    observe(); observe(); await flush(); expect(events).toHaveBeenCalledOnce();
    expect(events.mock.calls[0][2].transaction_id).toBe("MJ-000123");
  });

  it("never downgrades terminal memory when the callback's storage write failed", async () => {
    const stop = observe(); await flush();
    storageApi.setItem.mockImplementationOnce(() => { throw new Error("quota exceeded"); });
    callback()(); stop();
    expect(record().state).toBe("attempted");
    observe(); await vi.advanceTimersByTimeAsync(60000);
    expect(events).toHaveBeenCalledOnce();
  });

  it.each(["not-json", "null", "{}", '{"version":2,"state":"attempted","attempts":999}'])("fails closed on malformed persisted records: %s", async raw => {
    stored.set(key, raw); observe(); await flush(); expect(events).not.toHaveBeenCalled(); expect(stored.get(key)).toBe(raw);
  });

  it("waits for an existing fallback lease to expire without discarding it", async () => {
    stored.set(key + ":lease", JSON.stringify({ owner: "another-tab", expiresAt: now + 2000 }));
    observe(); await flush(); expect(events).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000); expect(events).toHaveBeenCalledOnce();
  });

  it("ignores lease/unrelated storage events to prevent fallback write ping-pong", async () => {
    observe(); await flush(); const writes = storageApi.setItem.mock.calls.length;
    for (let index = 0; index < 30; index++) {
      dispatchStorage(key + ":lease"); dispatchStorage("unrelated-key"); await flush();
    }
    expect(events).toHaveBeenCalledOnce(); expect(storageApi.setItem).toHaveBeenCalledTimes(writes);
  });

  it("does not acquire fallback leases during the persisted retry cooldown", async () => {
    observe(); await flush(); const writes = storageApi.setItem.mock.calls.length;
    await vi.advanceTimersByTimeAsync(29999);
    expect(storageApi.setItem).toHaveBeenCalledTimes(writes);
    expect(events).toHaveBeenCalledOnce();
  });

  it("observes another tab's completed record without re-emitting or rewriting it", async () => {
    observe(); await flush(); stored.set(key, JSON.stringify({ ...record(), state: "callback_observed" }));
    dispatchStorage(key); await flush(); await vi.advanceTimersByTimeAsync(60000);
    expect(events).toHaveBeenCalledOnce(); expect(record().state).toBe("callback_observed");
  });

  it("accepts another tab's callback evidence even when local memory has a higher attempt counter", async () => {
    observe(); await vi.advanceTimersByTimeAsync(30000);
    expect(events).toHaveBeenCalledTimes(2);
    stored.set(key, JSON.stringify({ ...record(), attempts: 1, state: "callback_observed" }));
    dispatchStorage(key); await flush(); await vi.advanceTimersByTimeAsync(330000);
    expect(events).toHaveBeenCalledTimes(2);
  });
});
