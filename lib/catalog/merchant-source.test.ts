import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { products } from "@/data/products";
import { getPublicProducts } from "@/lib/catalog";
import { readPublicDatabaseCatalog, type DatabaseCatalog } from "@/lib/catalog/database-products";
import { getMerchantItems, renderMerchantXml } from "@/lib/google-merchant";
import { getProductSchema } from "@/lib/seo";
import type { Product } from "@/types/product";

const cacheState = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("react", () => ({ cache: (fn: unknown) => fn }));
vi.mock("next/cache", () => ({
  unstable_noStore: vi.fn(),
  unstable_cache: (fn: () => Promise<unknown>) => async () => cacheState.value ??= await fn()
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({})) }));
vi.mock("@/lib/supabase/config", () => ({ getSupabasePublicConfig: () => ({ url: "https://catalog.supabase.co", anonKey: "public-test-key" }) }));
vi.mock("@/lib/catalog/database-products", () => ({ readPublicDatabaseCatalog: vi.fn() }));

const slugs = ["anel-ouro-18k-com-perola", "alianca-ouro-18k-redonda-com-trancas"];
const legacy = slugs.map((slug) => products.find((product) => product.slug === slug)!);
const images = new Set(legacy.flatMap((product) => product.images));

function database(source: Product[]): DatabaseCatalog {
  return {
    products: source.map((product, index) => ({
      id: `database-${index}`, legacy_id: product.id, slug: product.slug, name: product.name,
      category_id: product.category, subcategory_id: null, material_id: "gold",
      price: product.price, old_price: product.oldPrice ?? null, description: product.description,
      discount_percent: null, cash_discount_percent: null, installments_count: 12,
      price_label_override: null, installments_text_override: null, tags: [],
      stock_status: "made_to_order", sale_unit: product.category === "Alianças" ? "pair" : "unit",
      is_active: true, is_featured: false, is_custom_order: true, allow_whatsapp_quote: true,
      engraving_available: false, engraving_included: false, jewelry_box_included: false,
      size_min: 8, size_max: 35
    })),
    images: source.map((product, index) => ({ id: `image-${index}`, product_id: `database-${index}`,
      source_type: "local", path: product.images[0], is_primary: true, sort_order: 0 })),
    categories: ["Anéis", "Alianças"].map((name) => ({ id: name, name, slug: name, is_active: true })),
    subcategories: [], materials: [{ id: "gold", name: "Ouro 18k", slug: "ouro18k", is_active: true }]
  };
}

beforeEach(() => {
  cacheState.value = undefined;
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PRODUCT_CATALOG_SOURCE", "database");
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("Merchant usa o catálogo administrado", () => {
  it("corrige os dois preços sem alterar IDs e coincide com o JSON-LD", async () => {
    const updated = database(legacy.map((product, index) => ({ ...product, price: [3600, 24900][index], oldPrice: index ? 29900 : null })));
    vi.mocked(readPublicDatabaseCatalog).mockResolvedValue(updated);
    const source = await getPublicProducts({ fresh: true });
    const feed = getMerchantItems(source, images);
    expect(feed.map((item) => item.sale_price ?? item.price)).toEqual(["3600.00 BRL", "24900.00 BRL"]);
    expect(feed[1]).toMatchObject({ price: "29900.00 BRL", sale_price: "24900.00 BRL" });
    for (const product of source) {
      const schema = getProductSchema(product);
      expect(feed.find((item) => item.id === product.id)).toMatchObject({ id: schema.sku, link: schema.url });
      expect(schema.offers).toMatchObject({ price: product.price!.toFixed(2) });
    }
    expect(legacy.map((product) => product.price)).toEqual([990, 18900]);
  });

  it("ignora cache antigo no feed e falha sem fallback quando a fonte cai", async () => {
    vi.mocked(readPublicDatabaseCatalog).mockResolvedValue(database(legacy));
    expect((await getPublicProducts())[0].price).toBe(990);
    vi.mocked(readPublicDatabaseCatalog).mockResolvedValue(database([{ ...legacy[0], price: 3600 }, legacy[1]]));
    expect((await getPublicProducts({ fresh: true }))[0].price).toBe(3600);
    expect((await getPublicProducts())[0].price).toBe(990);
    vi.mocked(readPublicDatabaseCatalog).mockRejectedValue(new Error("private-database-error"));
    await expect(getPublicProducts({ fresh: true })).rejects.toThrow("public_catalog_unavailable");
    expect((await getPublicProducts())[0].price).toBe(990);
  });

  it("não ressuscita ocultos/removidos; inclui novo UUID e preserva ID após editar slug", async () => {
    const catalog = database(legacy);
    catalog.products[0].is_active = false;
    catalog.products[1].slug = "alianca-renomeada";
    catalog.products.push({ ...catalog.products[1], id: "33333333-3333-4333-8333-333333333333", legacy_id: null, slug: "alianca-nova" });
    catalog.images.push({ ...catalog.images[1], id: "new-image", product_id: catalog.products[2].id });
    vi.mocked(readPublicDatabaseCatalog).mockResolvedValue(catalog);
    const feed = getMerchantItems(await getPublicProducts({ fresh: true }), images);
    expect(feed).toHaveLength(2);
    expect(feed.map((item) => item.id)).toEqual([legacy[1].id, catalog.products[2].id]);
    expect(feed[0].link).toContain("/produtos/alianca-renomeada");
    expect(renderMerchantXml(feed)).not.toContain(legacy[0].slug);
    catalog.products = catalog.products.slice(2);
    const afterRemoval = getMerchantItems(await getPublicProducts({ fresh: true }), images);
    expect(afterRemoval).toHaveLength(1);
    expect(afterRemoval[0].id).toBe(catalog.products[0].id);
  });
});
