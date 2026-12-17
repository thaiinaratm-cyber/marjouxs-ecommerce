"use client";

import { useEffect } from "react";
import { trackGoogleAdsPurchaseWhenReady } from "@/lib/google-ads";
import type { PublicOrder } from "@/types/checkout";

/** Fresh public snapshot read by the tracking page, never URL or cart amounts. */
export function GoogleAdsOrderRecovery({ order }: { order: PublicOrder | null }) {
  useEffect(() => trackGoogleAdsPurchaseWhenReady(order), [order]);
  return null;
}
