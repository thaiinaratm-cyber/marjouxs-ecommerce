/** Observe public Consent Mode commands; never issue a grant or inspect Google internals. */
export function googleAdsConsentDenied(layer: unknown): boolean {
  if (layer === undefined) return false; // Unknown: the Google tag retains its own consent policy.
  if (!Array.isArray(layer)) return true;
  const decisions: Record<string, boolean | undefined> = {};
  try {
    for (const entry of layer) {
      if (!entry || typeof entry !== "object") continue;
      const command = entry as Record<number, unknown>;
      if (command[0] !== "consent") continue;
      if (command[1] !== "default" && command[1] !== "update") return true;
      const settings = command[2];
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) return true;
      const consent = settings as Record<string, unknown>;
      const region = consent.region;
      if (region !== undefined && (!Array.isArray(region) || region.length === 0 || region.some(value => typeof value !== "string" || !value))) return true;
      for (const field of ["ad_storage", "ad_user_data"]) {
        const value = consent[field];
        if (value === undefined) continue;
        if (value !== "granted" && value !== "denied") return true;
        if (value === "denied") decisions[field] = true;
        // Without a visitor region, a regional grant cannot override a denial.
        else if (region === undefined && (command[1] === "update" || decisions[field] === undefined)) decisions[field] = false;
      }
    }
    return Object.values(decisions).some(value => value === true);
  } catch {
    return true;
  }
}
