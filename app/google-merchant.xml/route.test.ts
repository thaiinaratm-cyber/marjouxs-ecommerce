import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { products } from "@/data/products";
import { GET } from "./route";
import { getPublicProducts } from "@/lib/catalog";
import { filterAccessibleMerchantImages } from "@/lib/google-merchant-image-access";

vi.mock("@/lib/catalog", () => ({ getPublicProducts: vi.fn() }));
vi.mock("@/lib/google-merchant-image-access", () => ({ filterAccessibleMerchantImages: vi.fn() }));
beforeEach(() => {
  vi.stubEnv("PRODUCT_CATALOG_SOURCE", "database");
  vi.mocked(filterAccessibleMerchantImages).mockImplementation(async (items) => items);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("GET /google-merchant.xml", () => {
  it("falha fechada se a fonte administrada não estiver configurada", async () => {
    vi.stubEnv("PRODUCT_CATALOG_SOURCE", "static");
    expect((await GET()).status).toBe(503);
    expect(getPublicProducts).not.toHaveBeenCalled();
  });
  it("consulta a fonte pública a cada chamada e entrega XML sem autenticação", async () => {
    vi.stubEnv("MERCHANT_PRODUCT_IMAGES", JSON.stringify(products.flatMap((product) => product.images)));
    vi.mocked(getPublicProducts).mockResolvedValue(products);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("<g:identifier_exists>false</g:identifier_exists>");
    await GET();
    expect(getPublicProducts).toHaveBeenCalledTimes(2);
    expect(getPublicProducts).toHaveBeenCalledWith({ fresh: true });
  });

  it("retorna 503 sem vazar detalhes internos em falha de leitura", async () => {
    vi.stubEnv("MERCHANT_PRODUCT_IMAGES", "[]");
    vi.mocked(getPublicProducts).mockRejectedValue(new Error("internal-secret-database-token"));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("Feed temporariamente indisponível.");
    expect(response.headers.get("retry-after")).toBe("300");
  });

  it("não publica catálogo vazio se não houver produtos ou inventário de imagens", async () => {
    vi.stubEnv("MERCHANT_PRODUCT_IMAGES", "[]");
    vi.mocked(getPublicProducts).mockResolvedValue(products);
    expect((await GET()).status).toBe(503);
    vi.stubEnv("MERCHANT_PRODUCT_IMAGES", JSON.stringify(products.flatMap((product) => product.images)));
    vi.mocked(getPublicProducts).mockResolvedValue([]);
    expect((await GET()).status).toBe(503);
  });

  it("não publica XML parcial ou vazio quando a verificação de imagens falha", async () => {
    vi.stubEnv("MERCHANT_PRODUCT_IMAGES", JSON.stringify(products.flatMap((product) => product.images)));
    vi.mocked(getPublicProducts).mockResolvedValue(products);
    vi.mocked(filterAccessibleMerchantImages).mockRejectedValueOnce(new Error("private upstream URL"));
    const failure = await GET();
    expect(failure.status).toBe(503);
    expect(await failure.text()).toBe("Feed temporariamente indisponível.");
    vi.mocked(filterAccessibleMerchantImages).mockResolvedValueOnce([]);
    expect((await GET()).status).toBe(503);
    expect((await GET()).status).toBe(200);
  });

  it("reflete preço editado, produto novo e remoção sem unir o snapshot estático", async () => {
    const legacy = products.find((product) => product.slug === "anel-ouro-18k-com-perola")!;
    const newProduct = { ...legacy, id: "12345678-1234-1234-1234-123456789012", slug: "anel-novo", price: 1250 };
    vi.stubEnv("MERCHANT_PRODUCT_IMAGES", JSON.stringify(legacy.images));
    vi.mocked(getPublicProducts).mockResolvedValueOnce([{ ...legacy, price: 3600 }, newProduct])
      .mockResolvedValueOnce([newProduct]);
    const updated = await (await GET()).text();
    expect(updated).toContain("3600.00 BRL");
    expect(updated).not.toContain("990.00 BRL");
    expect(updated.match(/<item>/g)).toHaveLength(2);
    const removed = await (await GET()).text();
    expect(removed).not.toContain(`<g:id>${legacy.id}</g:id>`);
    expect(removed).toContain(`<g:id>${newProduct.id}</g:id>`);
    expect(removed.match(/<item>/g)).toHaveLength(1);
  });
});
