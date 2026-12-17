import { getPublicProducts } from "@/lib/catalog";
import { getCatalogSource } from "@/lib/catalog/config";
import { getMerchantItems, renderMerchantXml } from "@/lib/google-merchant";
import { filterAccessibleMerchantImages } from "@/lib/google-merchant-image-access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    // A missing deployment setting must not silently revive the legacy feed.
    if (getCatalogSource() !== "database") throw new Error("Merchant requires the administered catalog");
    // Embed only public image paths during build; deployed functions need not
    // contain public/. Catalog and prices remain dynamic.
    const images: string[] = JSON.parse(process.env.MERCHANT_PRODUCT_IMAGES ?? "[]");
    const products = await getPublicProducts({ fresh: true });
    const items = await filterAccessibleMerchantImages(getMerchantItems(
      products, new Set(images), process.env.NEXT_PUBLIC_SUPABASE_URL
    ));
    if (!items.length) throw new Error("Empty Merchant catalog");
    return new Response(renderMerchantXml(items), {
      headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" }
    });
  } catch {
    return new Response("Feed temporariamente indisponível.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "300" }
    });
  }
}
