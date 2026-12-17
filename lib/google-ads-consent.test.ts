import { describe, expect, it } from "vitest";
import { googleAdsConsentDenied } from "@/lib/google-ads-consent";

describe("Google Ads public consent command guard", () => {
  it("leaves unknown consent to Google; it does not invent a grant", () => {
    expect(googleAdsConsentDenied(undefined)).toBe(false);
    expect(googleAdsConsentDenied([])).toBe(false);
    expect(googleAdsConsentDenied([["config", "AW-18482833340"]])).toBe(false);
  });

  it.each(["ad_storage", "ad_user_data"])("blocks explicit %s denial", field => {
    expect(googleAdsConsentDenied([["consent", "default", { [field]: "denied" }]])).toBe(true);
  });

  it("accepts arguments-like objects used by the official gtag queue", () => {
    expect(googleAdsConsentDenied([{ 0: "consent", 1: "update", 2: { ad_user_data: "denied" } }])).toBe(true);
  });

  it("requires each denied field to be explicitly granted in a global update", () => {
    const commands: unknown[] = [
      ["consent", "default", { ad_storage: "denied", ad_user_data: "denied" }],
      ["consent", "update", { ad_storage: "granted" }]
    ];
    expect(googleAdsConsentDenied(commands)).toBe(true);
    commands.push(["consent", "update", { ad_user_data: "granted" }]);
    expect(googleAdsConsentDenied(commands)).toBe(false);
  });

  it("does not let a subsequent default or unknown-region grant undo denial", () => {
    expect(googleAdsConsentDenied([
      ["consent", "default", { ad_storage: "denied", region: ["BR"] }],
      ["consent", "default", { ad_storage: "granted" }]
    ])).toBe(true);
    expect(googleAdsConsentDenied([
      ["consent", "default", { ad_storage: "denied" }],
      ["consent", "update", { ad_storage: "granted", region: ["BR"] }]
    ])).toBe(true);
  });

  it("honors later denial after a grant", () => {
    expect(googleAdsConsentDenied([
      ["consent", "update", { ad_storage: "granted" }],
      ["consent", "update", { ad_storage: "denied" }]
    ])).toBe(true);
  });

  it("does not confuse personalization/analytics with Ads measurement consent", () => {
    expect(googleAdsConsentDenied([
      ["consent", "default", { analytics_storage: "denied", ad_personalization: "denied", ad_storage: "granted", ad_user_data: "granted" }]
    ])).toBe(false);
  });

  it.each([
    null, {}, "granted",
    [["consent", "unknown", {}]], [["consent", "update", null]], [["consent", "update", []]],
    [["consent", "update", { ad_storage: true }]], [["consent", "update", { ad_user_data: "invalid" }]],
    [["consent", "default", { region: "BR" }]], [["consent", "default", { region: [] }]],
    [["consent", "default", { region: ["BR", 123] }]]
  ])("fails closed for malformed consent commands: %j", layer => {
    expect(googleAdsConsentDenied(layer)).toBe(true);
  });

  it("fails closed if consent properties cannot be safely inspected", () => {
    const settings = Object.defineProperty({}, "ad_storage", { get: () => { throw new Error("blocked"); } });
    expect(googleAdsConsentDenied([["consent", "update", settings]])).toBe(true);
  });
});
