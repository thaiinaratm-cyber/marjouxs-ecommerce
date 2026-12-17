import { getGooglePageContext, GOOGLE_TAG_READY_EVENT } from "@/lib/google-tag";
import { googleAdsConsentDenied } from "@/lib/google-ads-consent";
import type { GoogleAdsPurchase } from "@/lib/google-ads";

export const ADS_RECOVERY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ADS_OBSERVATION_WINDOW_MS = 15 * 60 * 1000;
export const ADS_MAX_ATTEMPTS = 3;
export const ADS_RETRY_DELAYS_MS = [30_000, 300_000] as const;
const memory = new Map<string, DeliveryRecord>();
type DeliveryRecord = {
  version: 2;
  state: "attempted" | "callback_observed" | "exhausted";
  attempts: number;
  nextAttemptAt: number;
  expiresAt: number;
};

export function isGoogleAdsRecoveryEligible(order: { createdAt?: unknown; paidAt?: unknown }, now = Date.now()) {
  if (process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED === "false") return false;
  const activation = process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_V2_START_AT ?? "";
  // Explicit release boundary: never silently replay pre-release orders.
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(activation)) return false;
  const start = Date.parse(activation);
  const created = typeof order.createdAt === "string" ? Date.parse(order.createdAt) : NaN;
  const paid = typeof order.paidAt === "string" ? Date.parse(order.paidAt) : NaN;
  return [start, created, paid, now].every(Number.isFinite) && created >= start && paid >= created &&
    paid <= now && now - paid < ADS_RECOVERY_WINDOW_MS;
}

function storage() {
  try { return window.localStorage; } catch { return null; }
}

function readRecord(key: string): DeliveryRecord | null | "invalid" {
  let raw: string | null = null;
  try { raw = storage()?.getItem(key) ?? null; } catch { /* Memory remains available. */ }
  if (raw !== null) {
    try {
      const record = JSON.parse(raw) as DeliveryRecord;
      if (record.version !== 2 || !["attempted", "callback_observed", "exhausted"].includes(record.state) ||
          !Number.isInteger(record.attempts) || record.attempts < 1 || record.attempts > ADS_MAX_ATTEMPTS ||
          !Number.isFinite(record.nextAttemptAt) || !Number.isFinite(record.expiresAt)) return "invalid";
      const local = memory.get(key);
      // A failed storage write must not downgrade the stronger in-memory state.
      // A callback observed in either source ends automatic retries, even if a
      // different tab already recorded another attempt before seeing it.
      if (!local || (local.state !== "callback_observed" &&
          (record.state === "callback_observed" || record.attempts > local.attempts ||
          (record.attempts === local.attempts && local.state !== "exhausted")))) memory.set(key, record);
    } catch { return "invalid"; }
  }
  return memory.get(key) ?? null;
}

function saveRecord(key: string, record: DeliveryRecord) {
  memory.set(key, record);
  try { storage()?.setItem(key, JSON.stringify(record)); } catch { /* Same-page protection survives. */ }
}

// A readwrite transaction serializes simultaneous fallback attempts across tabs.
// Only a short, origin-wide expiry is stored. No order number or payload in IDB.
function reserveFallback(eligible: () => boolean): Promise<"reserved" | "busy" | "unavailable"> {
  return new Promise(resolve => {
    let done = false;
    let db: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    const finish = (result: "reserved" | "busy" | "unavailable") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      db?.close();
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { transaction?.abort(); } catch { /* The transaction may already be closing. */ }
      finish("busy");
    }, 1000);
    try {
      if (!window.indexedDB) { finish("unavailable"); return; }
      const open = window.indexedDB.open("marjouxs-ads-coordination", 1);
      open.onupgradeneeded = () => {
        if (done || !eligible()) { open.transaction?.abort(); return; }
        open.result.createObjectStore("locks");
      };
      open.onerror = () => finish("unavailable");
      open.onblocked = () => finish("busy");
      open.onsuccess = () => {
        db = open.result;
        if (done) { db.close(); return; }
        if (!eligible()) { finish("busy"); return; }
        try {
          transaction = db.transaction("locks", "readwrite");
          const store = transaction.objectStore("locks");
          let reserved = false;
          transaction.onabort = () => finish("unavailable");
          transaction.oncomplete = () => finish(reserved ? "reserved" : "busy");
          const request = store.get("until");
          request.onsuccess = () => {
            if (done || !eligible()) return;
            const now = Date.now();
            if (request.result > now && request.result <= now + 2000) return;
            store.put(now + 2000, "until");
            reserved = true;
          };
        } catch { finish("unavailable"); }
      };
    } catch { finish("unavailable"); }
  });
}

/** Browser recovery only. A callback is processing evidence, NEVER a Google receipt. */
export function observeGoogleAdsPurchase(purchase: GoogleAdsPurchase, order: { createdAt?: unknown; paidAt?: unknown }): () => void {
  if (typeof window === "undefined" || !isGoogleAdsRecoveryEligible(order)) return () => {};
  const expiresAt = Date.parse(order.paidAt as string) + ADS_RECOVERY_WINDOW_MS;
  const key = `marjouxs-google-ads-purchase:v2:${purchase.send_to}:${purchase.transaction_id}`;
  const legacyKey = `marjouxs-google-ads-purchase:${purchase.send_to}:${purchase.transaction_id}`;
  const leaseKey = key + ":lease";
  const owner = `${Date.now()}-${Math.random()}`; // Coordination only; never an analytics identifier.
  const deadline = Math.min(Date.now() + ADS_OBSERVATION_WINDOW_MS, expiresAt);
  let stopped = false;
  let busy = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let lockTimer: ReturnType<typeof setTimeout> | undefined;
  let lockController: AbortController | undefined;
  const eventNames = [GOOGLE_TAG_READY_EVENT, "online", "focus", "pageshow", "marjouxs:consent-changed"];
  const permitted = () => {
    try { return !googleAdsConsentDenied(window.dataLayer); } catch { return false; }
  };
  const available = () => window.navigator?.onLine !== false &&
    (typeof document === "undefined" || document.visibilityState !== "hidden");
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer); clearTimeout(deadlineTimer); clearTimeout(graceTimer); clearTimeout(lockTimer);
    lockController?.abort();
    eventNames.forEach(name => window.removeEventListener(name, wake));
    window.removeEventListener("storage", onStorage);
    if (typeof document !== "undefined") document.removeEventListener?.("visibilitychange", wake);
  };
  const schedule = (delay = 5_000) => {
    clearTimeout(retryTimer);
    if (!stopped && !graceTimer && available()) retryTimer = setTimeout(wake, Math.min(delay, Math.max(0, deadline - Date.now())));
  };

  const dueRecord = () => {
    try { if (storage()?.getItem(legacyKey) === "1") { stop(); return false; } } catch { /* Optional storage. */ }
    const old = readRecord(key);
    if (old === "invalid" || old?.state === "callback_observed" || old?.state === "exhausted") {
      if (!graceTimer) stop();
      return false;
    }
    if (old && old.nextAttemptAt > Date.now()) return false;
    return old;
  };

  const send = () => {
    if (stopped || Date.now() >= deadline || !available() || !permitted()) return false;
    if (!window.marjouxsGoogleTagReady || typeof window.gtag !== "function") return false;
    const old = dueRecord();
    if (old === false) return false;
    const attempts = (old?.attempts ?? 0) + 1;
    if (attempts > ADS_MAX_ATTEMPTS) { stop(); return false; }
    const record: DeliveryRecord = { version: 2, attempts, expiresAt,
      state: attempts === ADS_MAX_ATTEMPTS ? "exhausted" : "attempted",
      nextAttemptAt: attempts === ADS_MAX_ATTEMPTS ? expiresAt : Date.now() + ADS_RETRY_DELAYS_MS[attempts - 1] };
    // Persist an attempt BEFORE invoking gtag; do not call it delivered.
    saveRecord(key, record);
    if (attempts === ADS_MAX_ATTEMPTS) graceTimer = setTimeout(stop, 5_000);
    try {
      window.gtag("event", "conversion", {
        ...purchase, ...getGooglePageContext(), event_timeout: 2000,
        event_callback: () => {
          if (stopped || !permitted()) return;
          const current = readRecord(key);
          if (current && current !== "invalid" && current.attempts === attempts) {
            saveRecord(key, { ...current, state: "callback_observed" });
            stop();
          }
        }
      });
    } catch { /* Keep the attempt and its bounded retry, without recording provider text. */ }
    return true;
  };

  async function withLease() {
    if (stopped || !permitted() || !available()) return;
    const store = storage();
    let written = false;
    try {
      if (store) {
        const existing = store.getItem(leaseKey);
        if (existing) {
          const lease = JSON.parse(existing) as { expiresAt?: unknown };
          if (typeof lease.expiresAt !== "number") return;
          if (lease.expiresAt > Date.now()) return;
        }
        store.setItem(leaseKey, JSON.stringify({ owner, expiresAt: Date.now() + 2000 }));
        written = true;
        await Promise.resolve();
        if (JSON.parse(store.getItem(leaseKey) ?? "null")?.owner !== owner) return;
      }
      send();
    } catch {
      // Without storage, memory + Google's stable transaction ID are the fallback.
      if (!written) send();
    } finally {
      if (written) {
        try { if (JSON.parse(store?.getItem(leaseKey) ?? "null")?.owner === owner) store?.removeItem(leaseKey); } catch { /* Lease expires. */ }
      }
    }
  }

  async function attempt() {
    if (stopped || busy) return;
    if (Date.now() >= deadline) { stop(); return; }
    if (!available() || !permitted() || !window.marjouxsGoogleTagReady || typeof window.gtag !== "function") { schedule(); return; }
    // Avoid lock/lease writes while another tab's attempt is still cooling down.
    if (dueRecord() === false) { schedule(); return; }
    busy = true;
    let lockFinished = false;
    let allowLockCallback = true;
    try {
      let locks: LockManager | undefined;
      try { locks = window.navigator?.locks; } catch { /* Restricted browser context: use the lease. */ }
      if (locks?.request) {
        lockController = new AbortController();
        const timedOut = new Promise<boolean>(resolve => {
          lockTimer = setTimeout(() => { allowLockCallback = false; lockController?.abort(); resolve(false); }, 1000);
        });
        try {
          lockFinished = await Promise.race([
            locks.request(key, { signal: lockController.signal }, () => {
              if (!allowLockCallback || stopped) return false;
              send(); return true;
            }), timedOut
          ]);
        } catch { lockFinished = false; }
        finally { allowLockCallback = false; clearTimeout(lockTimer); }
      }
      if (!lockFinished && !stopped && permitted() && available()) {
        const result = await reserveFallback(() => !stopped && permitted() && available() && dueRecord() !== false);
        if (result === "reserved") send();
        else if (result === "unavailable") await withLease();
      }
    } finally { busy = false; schedule(); }
  }
  function wake() { clearTimeout(retryTimer); void attempt(); }
  function onStorage(event: StorageEvent) {
    // Lease writes must never wake another lease holder (cross-tab ping-pong).
    if (event.key === key || event.key === legacyKey) wake();
  }
  eventNames.forEach(name => window.addEventListener(name, wake));
  window.addEventListener("storage", onStorage);
  if (typeof document !== "undefined") document.addEventListener?.("visibilitychange", wake);
  deadlineTimer = setTimeout(stop, Math.max(0, deadline - Date.now()));
  wake();
  return stop;
}
