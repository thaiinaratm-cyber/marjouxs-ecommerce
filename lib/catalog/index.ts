import "server-only";

import { createClient } from "@supabase/supabase-js";
import { unstable_cache, unstable_noStore } from "next/cache";
import { cache } from "react";
import { products } from "@/data/products";
import { getCatalogSource, isCatalogFallbackEnabled } from "@/lib/catalog/config";
import { readPublicDatabaseCatalog } from "@/lib/catalog/database-products";
import { normalizePublicDatabaseCatalog } from "@/lib/catalog/normalize-public";
import { resolvePublicCatalog } from "@/lib/catalog/resolve";
import { searchProducts } from "@/lib/product-discovery";
import { MAX_FALLBACK_CANDIDATES, resolveDatabaseRecommendations, selectRelatedProducts,
  type RecommendationRow, type RelatedProductsResult } from "@/lib/product-recommendations";
import { getSupabaseAdmin } from "@/lib/checkout/supabase";
import { getRingProductSubcategorySlug, matchesRingMaterial, type RingMaterialSlug, type RingSubcategorySlug } from "@/lib/ring-filters";
import { getVisibleProducts } from "@/lib/products";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import type { CategoryName, Product } from "@/types/product";

async function readDatabaseProducts(): Promise<Product[]> {
  const { url, anonKey } = getSupabasePublicConfig();
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store", signal: AbortSignal.timeout(8000) })
    }
  });
  const catalog = await readPublicDatabaseCatalog(client);
  return normalizePublicDatabaseCatalog(catalog, products, url);
}

const readCachedDatabaseProducts = unstable_cache(readDatabaseProducts,
  ["marjouxs-public-catalog-v4"], { revalidate: 300, tags: ["marjouxs-public-catalog"] });

const getPublicCatalog = cache(async (fresh = false): Promise<Product[]> => {
  unstable_noStore();
  return resolvePublicCatalog({
    source: getCatalogSource(),
    fallback: isCatalogFallbackEnabled(),
    staticProducts: products,
    // Development admin and storefront can run in separate processes/ports.
    // Read fresh data there; production retains the shared invalidation tag.
    readDatabase: fresh || process.env.NODE_ENV === "development" ? readDatabaseProducts : readCachedDatabaseProducts
  });
});

export const getPublicProducts = cache(async (options?: { fresh?: boolean }): Promise<Product[]> =>
  getVisibleProducts(await (options?.fresh ? getPublicCatalog(true) : getPublicCatalog()))
);

export async function getPublicProductBySlug(slug: string) {
  return (await getPublicCatalog()).find((product) => product.slug === slug);
}

export async function getPublicProductsByCategory(category: CategoryName) {
  return (await getPublicProducts()).filter((product) => product.category === category);
}

export async function getPublicProductsBySubcategory(category: CategoryName, subcategory: string) {
  return (await getPublicProducts()).filter((product) => product.category === category && product.subcategory === subcategory);
}

export async function searchPublicProducts(query: string, limit?: number) {
  return searchProducts(await getPublicProducts(), query, limit);
}

export async function getPublicRelatedProducts(product: Product, limit = 4): Promise<RelatedProductsResult> {
  if (getCatalogSource() === "static") {
    return { mode: "automatic", products: selectRelatedProducts(product, await getPublicProducts(), limit) };
  }
  // Reuse the PDP catalog snapshot; the RPC checks current availability in one batch.
  const catalog = await getPublicCatalog();
  const fallback = selectRelatedProducts(product, catalog, MAX_FALLBACK_CANDIDATES).map(candidate => candidate.slug);
  try {
    const { data, error } = await getSupabaseAdmin().rpc("ecommerce_get_product_recommendations", {
      p_slug: product.slug, p_fallback: fallback
    }).abortSignal(AbortSignal.timeout(2500));
    if (!error && Array.isArray(data)) {
      return resolveDatabaseRecommendations(product, catalog, data as RecommendationRow[], limit);
    }
  } catch {
    // Do not replace a potentially curated selection with automatic suggestions on read failure.
  }
  return { mode: "automatic", products: [] };
}

export async function getPublicRingProducts(material: RingMaterialSlug, subcategory?: RingSubcategorySlug) {
  return (await getPublicProductsByCategory("Anéis"))
    .filter((product) => matchesRingMaterial(product, material))
    .filter((product) => !subcategory || getRingProductSubcategorySlug(product) === subcategory);
}
