import "server-only";
import { unstable_cache } from "next/cache";
import { SITE_URL } from "@/lib/seo";
import { resolveMerchantImage } from "@/lib/google-merchant-images";
import type { MerchantItem } from "@/lib/google-merchant";

const FAILURE = "Merchant image verification unavailable";
const MAX_CONCURRENT_REQUESTS = 6;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const IMAGE_MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif"
};

async function verifyStorageImage(url: string): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "HEAD",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(4_000)
    });
  } catch {
    throw new Error(FAILURE);
  }
  if (response.status === 408 || response.status === 429 || response.status >= 500) throw new Error(FAILURE);
  if (!response.ok) return false;
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const extension = new URL(url).pathname.match(/\.([a-z]+)$/i)?.[1].toLowerCase();
  if (!extension || !contentType || IMAGE_MIME_TYPES[extension] !== contentType) return false;
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length.trim()) || !Number.isFinite(Number(length))
    || Number(length) <= 0 || Number(length) > MAX_IMAGE_BYTES)) return false;
  return true;
}

async function cachedStorageImage(url: string): Promise<boolean> {
  // Next may return stale data while revalidating, including after a failed refresh.
  // Bound its age explicitly so an old success cannot hide an upstream outage.
  const cached = await unstable_cache(async () => ({
    accessible: await verifyStorageImage(url),
    checkedAt: Date.now()
  }), ["merchant-image-head-v2", url], { revalidate: 300 })();
  const age = Date.now() - cached.checkedAt;
  if (Number.isFinite(age) && age >= 0 && age <= 300_000) return cached.accessible;
  return verifyStorageImage(url);
}

/** Input image URLs must already have passed resolveMerchantImage and the local inventory. */
export async function filterAccessibleMerchantImages(items: MerchantItem[]): Promise<MerchantItem[]> {
  const urls = Array.from(new Set(items.flatMap((item) => [item.image_link, ...item.additional_image_link])));
  const accessible = new Map<string, boolean>();
  const remote: Array<{ original: string; canonical: string }> = [];
  const storageOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL;
  for (const image of urls) {
    try {
      const url = new URL(image);
      // Local files have already been checked against the build inventory; no HTTP loopback.
      if (url.origin === new URL(SITE_URL).origin && url.pathname.startsWith("/produtos/")) {
        const path = decodeURIComponent(url.pathname);
        accessible.set(image, Boolean(resolveMerchantImage(image, new Set([path]))));
        continue;
      }
    } catch {
      accessible.set(image, false);
      continue;
    }
    const canonical = resolveMerchantImage(image, new Set(), storageOrigin);
    if (!canonical) accessible.set(image, false);
    else remote.push({ original: image, canonical });
  }

  let next = 0;
  let failed = false;
  const checks = new Map<string, Promise<boolean>>();
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_REQUESTS, remote.length) }, async () => {
    while (!failed && next < remote.length) {
      const { original, canonical } = remote[next++];
      try {
        let check = checks.get(canonical);
        if (!check) {
          check = cachedStorageImage(canonical);
          checks.set(canonical, check);
        }
        accessible.set(original, await check);
      } catch {
        failed = true;
        throw new Error(FAILURE);
      }
    }
  }));

  return items.flatMap((item) => accessible.get(item.image_link) ? [{
    ...item,
    additional_image_link: item.additional_image_link.filter((image) => accessible.get(image))
  }] : []);
}
