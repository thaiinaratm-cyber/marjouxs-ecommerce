export type GoogleAnalyticsIdentifiers = Readonly<{
  clientId: string | null;
  sessionId: string | null;
}>;

export type GoogleAnalyticsIdentifierOptions = {
  /** A future CMP can supply its current analytics-storage decision here. */
  isAnalyticsStorageAllowed?: () => boolean | undefined;
};

type GoogleTagBrowser = {
  gtag?: (...args: unknown[]) => void;
  dataLayer?: unknown[];
};

const IDENTIFIER_DEADLINE_MS = 250;
const TAG_POLL_INTERVAL_MS = 25;

export function normalizeGa4ClientId(value: unknown): string | null {
  return typeof value === "string" && /^\d{1,20}\.\d{1,20}$/.test(value)
    ? value
    : null;
}

export function normalizeGa4SessionId(value: unknown): string | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d{1,16}$/.test(value))) {
    return null;
  }
  const numericValue = Number(value);
  return Number.isSafeInteger(numericValue) && numericValue > 0 ? String(numericValue) : null;
}

/**
 * This only observes public consent commands, without consuming the queue or
 * reading Google's internal state. Unknown consent is left to the Google API;
 * it is never converted into an artificial grant. Regional grants cannot undo
 * a denial here because this helper cannot establish the visitor's region.
 */
export function mayReadIdentifiers(browser: GoogleTagBrowser, options: GoogleAnalyticsIdentifierOptions): boolean {
  try {
    const gate = options.isAnalyticsStorageAllowed?.();
    if (gate !== undefined && gate !== true) return false;

    const layer = browser.dataLayer;
    if (layer === undefined) return true;
    if (!Array.isArray(layer)) return false;

    let decision: boolean | undefined;
    for (const entry of layer) {
      if (entry === null || typeof entry !== "object") continue;
      const command = entry as Record<number, unknown>;
      if (command[0] !== "consent") continue;
      if (command[1] !== "default" && command[1] !== "update") return false;
      const settings = command[2];
      if (settings === null || typeof settings !== "object" || Array.isArray(settings)) return false;
      const consent = settings as Record<string, unknown>;
      const region = consent.region;
      if (region !== undefined && (!Array.isArray(region) || !region.length || region.some((value) => typeof value !== "string" || !value))) {
        return false;
      }
      const storage = consent.analytics_storage;
      if (storage === undefined) continue;
      if (storage !== "granted" && storage !== "denied") return false;
      if (storage === "denied") decision = false;
      else if (region === undefined && (command[1] === "update" || decision === undefined)) decision = true;
    }
    return decision !== false;
  } catch {
    // A broken CMP or inaccessible queue must not turn into permission.
    return false;
  }
}

/**
 * Capture identifiers for exactly one configured stream through the supported
 * gtag API. The single deadline includes waiting for the tag and its callbacks.
 * No cookie format (GS1/GS2), URL, or synthetic identifier is used as a fallback.
 */
export async function readGoogleAnalyticsIdentifiers(
  measurementId: string,
  options: GoogleAnalyticsIdentifierOptions = {}
): Promise<GoogleAnalyticsIdentifiers> {
  const empty = (): GoogleAnalyticsIdentifiers => Object.freeze({ clientId: null, sessionId: null });
  if (typeof window === "undefined" || typeof measurementId !== "string" || !/^G-[A-Z0-9]{1,32}$/.test(measurementId)) return empty();

  const browser = window as unknown as GoogleTagBrowser;
  if (!mayReadIdentifiers(browser, options)) return empty();

  return new Promise((resolve) => {
    let settled = false;
    let requested = false;
    let clientAnswered = false;
    let sessionAnswered = false;
    let clientId: string | null = null;
    let sessionId: string | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + IDENTIFIER_DEADLINE_MS;

    const finish = (discard = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(pollTimer);
      clearTimeout(deadlineTimer);
      resolve(discard || !mayReadIdentifiers(browser, options)
        ? empty()
        : Object.freeze({ clientId, sessionId }));
    };

    const receive = (field: "client_id" | "session_id", value: unknown) => {
      if (settled) return;
      if (!mayReadIdentifiers(browser, options)) {
        finish(true);
        return;
      }
      if (Date.now() >= deadline) {
        finish();
        return;
      }
      if (field === "client_id" && !clientAnswered) {
        clientAnswered = true;
        clientId = normalizeGa4ClientId(value);
      } else if (field === "session_id" && !sessionAnswered) {
        sessionAnswered = true;
        sessionId = normalizeGa4SessionId(value);
      }
      if (clientAnswered && sessionAnswered) finish();
    };

    const request = () => {
      if (settled || requested) return;
      if (!mayReadIdentifiers(browser, options)) {
        finish(true);
        return;
      }
      if (Date.now() >= deadline) {
        finish();
        return;
      }
      try {
        const gtag = browser.gtag;
        if (typeof gtag !== "function") {
          pollTimer = setTimeout(request, Math.min(TAG_POLL_INTERVAL_MS, deadline - Date.now()));
          return;
        }
        requested = true;
        gtag.call(browser, "get", measurementId, "client_id", (value: unknown) => receive("client_id", value));
        if (!settled) {
          if (!mayReadIdentifiers(browser, options)) finish(true);
          else gtag.call(browser, "get", measurementId, "session_id", (value: unknown) => receive("session_id", value));
        }
      } catch {
        finish(true);
      }
    };

    deadlineTimer = setTimeout(() => finish(), IDENTIFIER_DEADLINE_MS);
    request();
  });
}
