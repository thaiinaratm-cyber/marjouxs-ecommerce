import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MerchantItem } from "@/lib/google-merchant";

type ImageCheck = { accessible: boolean; checkedAt: number };
const cache = vi.hoisted(() => ({ values: new Map<string, Promise<ImageCheck>>(), configure: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/seo", () => ({ SITE_URL: "https://marjouxsjoias.com.br" }));
vi.mock("next/cache", () => ({
  unstable_cache: (callback: () => Promise<ImageCheck>, keys: string[], options: unknown) => {
    cache.configure(keys, options);
    return async () => {
      const key = JSON.stringify(keys);
      let pending = cache.values.get(key);
      if (!pending) {
        pending = callback();
        cache.values.set(key, pending);
      }
      try { return await pending; }
      catch (error) { cache.values.delete(key); throw error; }
    };
  }
}));
import { filterAccessibleMerchantImages } from "@/lib/google-merchant-image-access";

const origin = "https://catalog-example.supabase.co";
const remote = (name: string) => origin + "/storage/v1/object/public/ecommerce-product-images/id/" + name + ".jpg";
const local = "https://marjouxsjoias.com.br/produtos/local.jpg";
const makeItem = (id: string, image = remote(id), additional: string[] = []): MerchantItem => ({
  id, title: "Joia", description: "Descrição pública", link: "https://marjouxsjoias.com.br/produtos/joia-" + id,
  image_link: image, additional_image_link: additional, availability: "in_stock", price: "100.00 BRL",
  condition: "new", brand: "Marjouxs Joias", google_product_category: "200", product_type: "Anéis", identifier_exists: "false"
});
const imageResponse = () => new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "1234" } });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  cache.values.clear();
  cache.configure.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", origin);
  fetchMock = vi.fn().mockImplementation(async () => imageResponse());
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("Merchant public image accessibility", () => {
  it("does not HEAD local inventoried files or send untrusted URLs to the network", async () => {
    const input = [makeItem("local", local), makeItem("bad", "https://evil.example/a.jpg"),
      makeItem("signed", remote("a") + "?token=secret")];
    expect(await filterAccessibleMerchantImages(input)).toEqual([input[0]]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deduplicates URLs across products and roles and caches definitive checks by URL for 300 seconds", async () => {
    const input = [makeItem("a", remote("shared"), [remote("extra")]), makeItem("b", remote("extra"), [remote("shared")])];
    expect(await filterAccessibleMerchantImages(input)).toEqual(input);
    expect(await filterAccessibleMerchantImages(input)).toEqual(input);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const request = fetchMock.mock.calls[0][1];
    expect(request).toMatchObject({ method: "HEAD", redirect: "manual", credentials: "omit", cache: "no-store" });
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(request).not.toHaveProperty("headers");
    expect(cache.configure).toHaveBeenCalledWith(["merchant-image-head-v2", remote("shared")], { revalidate: 300 });
    await filterAccessibleMerchantImages([makeItem("new")]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("uses only the public catalog origin, never an alternative server setting", async () => {
    vi.stubEnv("SUPABASE_URL", "https://other-project.supabase.co");
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts a fresh check without network but rechecks expired successful results", async () => {
    const key = JSON.stringify(["merchant-image-head-v2", remote("a")]);
    cache.values.set(key, Promise.resolve({ accessible: true, checkedAt: Date.now() }));
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    cache.values.set(key, Promise.resolve({ accessible: true, checkedAt: Date.now() - 300_001 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects an expired successful cache on timeout and recovers without publishing stale data", async () => {
    const key = JSON.stringify(["merchant-image-head-v2", remote("a")]);
    cache.values.set(key, Promise.resolve({ accessible: true, checkedAt: Date.now() - 300_001 }));
    fetchMock.mockRejectedValueOnce(new Error("upstream timeout"));
    await expect(filterAccessibleMerchantImages([makeItem("a")])).rejects.toThrow(/^Merchant image verification unavailable$/);
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rechecks expired negative results and invalid future timestamps", async () => {
    const key = JSON.stringify(["merchant-image-head-v2", remote("a")]);
    for (const checkedAt of [Date.now() - 300_001, Date.now() + 60_000]) {
      cache.values.set(key, Promise.resolve({ accessible: false, checkedAt }));
      expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([403, 404, 410, 302])("excludes missing primary images on HTTP %s and never follows redirects", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status, headers: { location: "https://private.example/secret" } }));
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
  });

  it("removes unavailable additional images without changing the item or replacing its primary", async () => {
    fetchMock.mockImplementation(async (url: string) => url === remote("missing")
      ? new Response(null, { status: 404 }) : imageResponse());
    const input = makeItem("a", remote("main"), [remote("missing"), remote("extra"), local]);
    expect(await filterAccessibleMerchantImages([input])).toEqual([{ ...input, additional_image_link: [remote("extra"), local] }]);
    expect(input.additional_image_link).toHaveLength(3);
  });

  it.each([
    { "content-type": "text/html", "content-length": "123" },
    { "content-type": "image/svg+xml", "content-length": "123" },
    { "content-type": "image/avif", "content-length": "123" },
    { "content-type": "image/png", "content-length": "123" },
    { "content-type": "image/jpeg,image/png", "content-length": "123" },
    { "content-type": "image/jpeg", "content-length": "0" },
    { "content-type": "image/jpeg", "content-length": String(16 * 1024 * 1024 + 1) },
    { "content-type": "image/jpeg", "content-length": "invalid" },
    { "content-length": "123" }
  ])("excludes responses lacking a nonempty image representation: %j", async (headers) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200, headers: headers as HeadersInit }));
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toEqual([]);
  });

  it.each([
    ["jpg", "image/jpeg"], ["JPEG", "IMAGE/JPEG"], ["png", "image/png"],
    ["webp", "image/webp; charset=binary"], ["gif", "image/gif"]
  ])("accepts matching %s image MIME without a content-length header", async (extension, contentType) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200, headers: { "content-type": contentType } }));
    expect(await filterAccessibleMerchantImages([makeItem("a", remote("a").replace(/jpg$/, extension))])).toHaveLength(1);
  });

  it("accepts the 16 MiB size boundary without fetching the body", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200,
      headers: { "content-type": "image/jpeg", "content-length": String(16 * 1024 * 1024) } }));
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
    expect(fetchMock.mock.calls[0][1].method).toBe("HEAD");
  });

  it.each([408, 429, 500, 503])("fails the entire batch on transient HTTP %s, without caching an exclusion", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status }));
    await expect(filterAccessibleMerchantImages([makeItem("a"), makeItem("local", local)])).rejects.toThrow("Merchant image verification unavailable");
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed on network errors without exposing URLs or provider details", async () => {
    fetchMock.mockRejectedValueOnce(new Error("private provider detail: " + remote("secret")));
    await expect(filterAccessibleMerchantImages([makeItem("a")])).rejects.toThrow(/^Merchant image verification unavailable$/);
    expect(await filterAccessibleMerchantImages([makeItem("a")])).toHaveLength(1);
  });

  it("aborts a HEAD request after four seconds and rejects the batch", async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), milliseconds);
      return controller.signal;
    });
    fetchMock.mockImplementation((_url: string, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
    }));
    const result = expect(filterAccessibleMerchantImages([makeItem("a")])).rejects.toThrow("Merchant image verification unavailable");
    expect(timeout).toHaveBeenCalledWith(4000);
    await vi.advanceTimersByTimeAsync(4000);
    await result;
  });

  it("bounds parallel HEAD requests to six workers for a growing catalog", async () => {
    let active = 0;
    let maximum = 0;
    const release: Array<() => void> = [];
    fetchMock.mockImplementation(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise<void>((resolve) => release.push(resolve));
      active -= 1;
      return imageResponse();
    });
    const input = Array.from({ length: 12 }, (_, index) => makeItem(String(index)));
    const result = filterAccessibleMerchantImages(input);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6));
    release.splice(0).forEach((resolve) => resolve());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(12));
    release.splice(0).forEach((resolve) => resolve());
    expect(await result).toEqual(input);
    expect(maximum).toBe(6);
  });
});
