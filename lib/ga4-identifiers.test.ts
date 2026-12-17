import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeGa4ClientId,
  normalizeGa4SessionId,
  readGoogleAnalyticsIdentifiers
} from "@/lib/ga4-identifiers";

const STREAM = "G-PKW7PX2BWK";
const IDS = { clientId: "123456789.1730000000", sessionId: "1730000100" };
const EMPTY = { clientId: null, sessionId: null };
type Callback = (value: unknown) => void;
let browser: { gtag?: ReturnType<typeof vi.fn>; dataLayer?: unknown[] };

function answeringTag(client: unknown = IDS.clientId, session: unknown = IDS.sessionId) {
  return vi.fn((_command: unknown, _stream: unknown, field: unknown, callback: Callback) => {
    callback(field === "client_id" ? client : session);
  });
}

function waitingTag() {
  const callbacks: Record<string, Callback> = {};
  browser.gtag = vi.fn((_command: unknown, _stream: unknown, field: string, callback: Callback) => {
    callbacks[field] = callback;
  });
  return callbacks;
}

beforeEach(() => {
  vi.useFakeTimers();
  browser = { dataLayer: [] };
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", {});
});

afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GA4 identifier validation", () => {
  it.each(["123.456", "1234567890.1730000000", "0.1"])("accepts real numeric client format %s", (value) => {
    expect(normalizeGa4ClientId(value)).toBe(value);
  });

  it.each([undefined, null, 123, {}, "", "GA1.1.123.456", "email@example.com", "123.456 ", " 123.456", "1e3.4", "1.2.3", "123456789012345678901.1"])("rejects invalid client ID %s", (value) => {
    expect(normalizeGa4ClientId(value)).toBeNull();
  });

  it.each([1730000100, "1730000100", "001730000100"])("normalizes valid session %s", (value) => {
    expect(normalizeGa4SessionId(value)).toBe("1730000100");
  });

  it.each([undefined, null, false, {}, "", "0", 0, -1, 1.2, "1.2", "1e3", " 123", "123 ", Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, "9007199254740992", "GS2.1.s123$o2"])("rejects invalid session ID %s", (value) => {
    expect(normalizeGa4SessionId(value)).toBeNull();
  });
});

describe("official GA4 identifier capture", () => {
  it("gets both fields once for the exact stream without emitting an event or config", async () => {
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(IDS);
    expect(browser.gtag.mock.calls.map((args) => args.slice(0, 3))).toEqual([
      ["get", STREAM, "client_id"],
      ["get", STREAM, "session_id"]
    ]);
  });

  it.each([
    "_ga=GA1.1.999.111; _ga_OTHER=GS1.1.888.2.1.900.0.0.0; _ga_PKW7PX2BWK=GS1.1.777.2.1.800.0.0.0",
    "_ga=GA1.1.999.111; _ga_OTHER=GS2.1.s888$o2$g1$t900; _ga_PKW7PX2BWK=GS2.1.s777$o2$g1$t800"
  ])("uses official identifiers independently of GS1/GS2 and other streams: %s", async (cookie) => {
    const cookieRead = vi.fn(() => cookie);
    vi.stubGlobal("document", Object.defineProperty({}, "cookie", { get: cookieRead }));
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(IDS);
    expect(cookieRead).not.toHaveBeenCalled();
    expect(browser.gtag).toHaveBeenCalledTimes(2);
  });

  it("never reads cookies or URL tokens, even when official identifiers are unavailable", async () => {
    const forbidden = vi.fn(() => { throw new Error("Private source must not be read"); });
    vi.stubGlobal("document", Object.defineProperty({}, "cookie", { get: forbidden }));
    Object.defineProperty(browser, "location", { get: forbidden });
    browser.gtag = answeringTag(null, null);
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("does not share results between independent streams or concurrent captures", async () => {
    const calls: Array<{ stream: unknown; field: unknown; callback: Callback }> = [];
    browser.gtag = vi.fn((_command, stream, field, callback: Callback) => calls.push({ stream, field, callback }));
    const first = readGoogleAnalyticsIdentifiers(STREAM);
    const other = readGoogleAnalyticsIdentifiers("G-OTHER123");
    for (const call of calls) {
      call.callback(call.field === "client_id" ? (call.stream === STREAM ? "123.456" : "789.012") : 1730000100);
    }
    expect(await first).toEqual({ clientId: "123.456", sessionId: IDS.sessionId });
    expect(await other).toEqual({ clientId: "789.012", sessionId: IDS.sessionId });
    expect(browser.gtag).toHaveBeenCalledTimes(4);
  });

  it.each(["", "AW-18482833340", "G-OTHER123?token=private", "g-pkw7px2bwk", " G-PKW7PX2BWK", "G-"])("does not call the tag for invalid stream %s", async (stream) => {
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(stream)).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("returns empty during SSR", async () => {
    vi.stubGlobal("window", undefined);
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
  });

  it("bounds missing/blocked tag waiting to 250 ms", async () => {
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    await vi.advanceTimersByTimeAsync(249);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await capture).toEqual(EMPTY);
  });

  it("captures a tag that appears late, without resetting the global deadline", async () => {
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    await vi.advanceTimersByTimeAsync(100);
    const callbacks = waitingTag();
    await vi.advanceTimersByTimeAsync(25);
    callbacks.client_id(IDS.clientId);
    await vi.advanceTimersByTimeAsync(124);
    callbacks.session_id(IDS.sessionId);
    expect(await capture).toEqual(IDS);
    expect(browser.gtag).toHaveBeenCalledTimes(2);
  });

  it("uses one deadline for a late tag whose callbacks never arrive", async () => {
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    await vi.advanceTimersByTimeAsync(225);
    browser.gtag = vi.fn();
    await vi.advanceTimersByTimeAsync(25);
    expect(await capture).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("returns a valid partial result when one callback never arrives", async () => {
    const callbacks = waitingTag();
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    callbacks.client_id(IDS.clientId);
    await vi.advanceTimersByTimeAsync(250);
    const result = await capture;
    expect(result).toEqual({ clientId: IDS.clientId, sessionId: null });
    expect(Object.isFrozen(result)).toBe(true);
    callbacks.session_id(IDS.sessionId);
    callbacks.client_id("999.999");
    expect(result).toEqual({ clientId: IDS.clientId, sessionId: null });
  });

  it("finishes promptly when the API explicitly returns undefined or malformed data", async () => {
    browser.gtag = answeringTag("malformed", null);
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    browser.gtag = vi.fn((_command, _stream, _field, callback: Callback) => callback(undefined));
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
  });

  it("ignores duplicate callbacks without prematurely completing the capture", async () => {
    const callbacks = waitingTag();
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    callbacks.client_id(IDS.clientId);
    callbacks.client_id("999.999");
    expect(vi.getTimerCount()).toBe(1);
    callbacks.session_id(IDS.sessionId);
    expect(await capture).toEqual(IDS);
  });

  it("rejects callback data arriving exactly at the deadline regardless of timer ordering", async () => {
    const callbacks = waitingTag();
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    vi.setSystemTime(Date.now() + 250);
    callbacks.client_id(IDS.clientId);
    callbacks.session_id(IDS.sessionId);
    expect(await capture).toEqual(EMPTY);
  });

  it("handles a throwing tag safely", async () => {
    browser.gtag = vi.fn(() => { throw new Error("Blocked"); });
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
  });

  it("handles an inaccessible tag safely", async () => {
    Object.defineProperty(browser, "gtag", { get: () => { throw new Error("Blocked"); } });
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
  });
});

describe("analytics storage consent", () => {
  it.each(["default", "update"])("respects an explicit %s denial without calling get", async (command) => {
    browser.dataLayer = [["consent", command, { analytics_storage: "denied" }]];
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("reads native gtag arguments entries without consuming or mutating them", async () => {
    function queue(..._args: unknown[]) { return arguments; }
    const entry = queue("consent", "default", { analytics_storage: "denied" });
    browser.dataLayer = [entry];
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(browser.dataLayer).toEqual([entry]);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("allows a subsequent unscoped explicit consent update", async () => {
    browser.dataLayer = [
      ["consent", "default", { analytics_storage: "denied" }],
      ["consent", "update", { analytics_storage: "granted" }]
    ];
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(IDS);
  });

  it("does not assume a regional grant overrides a denial", async () => {
    browser.dataLayer = [
      ["consent", "default", { analytics_storage: "denied" }],
      ["consent", "default", { analytics_storage: "granted", region: ["BR"] }]
    ];
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("delegates unknown consent to Google without inventing a grant", async () => {
    browser.dataLayer = [{ event: "page_view" }, ["consent", "default", { ad_storage: "denied" }]];
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM, { isAnalyticsStorageAllowed: () => undefined })).toEqual(IDS);
    expect(browser.gtag.mock.calls.every(([command]) => command === "get")).toBe(true);
  });

  it.each([
    ["consent", "unknown", { analytics_storage: "granted" }],
    ["consent", "default", null],
    ["consent", "update", { analytics_storage: true }],
    ["consent", "default", { analytics_storage: "granted", region: "BR" }]
  ])("fails closed for a malformed consent command %j", async (...entry) => {
    browser.dataLayer = [entry];
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("fails closed for a malformed or inaccessible dataLayer", async () => {
    browser.gtag = answeringTag();
    Object.defineProperty(browser, "dataLayer", { configurable: true, value: {} });
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    Object.defineProperty(browser, "dataLayer", { get: () => { throw new Error("Consent unavailable"); } });
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it.each(["denied", "throw"])("fails closed for a CMP gate that is %s", async (mode) => {
    browser.gtag = answeringTag();
    expect(await readGoogleAnalyticsIdentifiers(STREAM, {
      isAnalyticsStorageAllowed: () => {
        if (mode === "throw") throw new Error("CMP unavailable");
        return false;
      }
    })).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("honors a denial added while waiting for a late tag", async () => {
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    browser.dataLayer?.push(["consent", "update", { analytics_storage: "denied" }]);
    browser.gtag = answeringTag();
    await vi.advanceTimersByTimeAsync(25);
    expect(await capture).toEqual(EMPTY);
    expect(browser.gtag).not.toHaveBeenCalled();
  });

  it("discards a previously received ID when consent is revoked before another callback", async () => {
    const callbacks = waitingTag();
    const capture = readGoogleAnalyticsIdentifiers(STREAM);
    callbacks.client_id(IDS.clientId);
    browser.dataLayer?.push(["consent", "update", { analytics_storage: "denied" }]);
    callbacks.session_id(IDS.sessionId);
    expect(await capture).toEqual(EMPTY);
  });

  it("does not request the session when consent is revoked during a synchronous client callback", async () => {
    browser.gtag = vi.fn((_command, _stream, _field, callback: Callback) => {
      callback(IDS.clientId);
      browser.dataLayer?.push(["consent", "update", { analytics_storage: "denied" }]);
    });
    expect(await readGoogleAnalyticsIdentifiers(STREAM)).toEqual(EMPTY);
    expect(browser.gtag).toHaveBeenCalledTimes(1);
  });

  it("rechecks the CMP decision at deadline even when no new callback arrives", async () => {
    let allowed = true;
    const callbacks = waitingTag();
    const capture = readGoogleAnalyticsIdentifiers(STREAM, { isAnalyticsStorageAllowed: () => allowed });
    callbacks.client_id(IDS.clientId);
    allowed = false;
    await vi.advanceTimersByTimeAsync(250);
    expect(await capture).toEqual(EMPTY);
  });
});
