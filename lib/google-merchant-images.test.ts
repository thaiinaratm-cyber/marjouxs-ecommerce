import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/seo", () => ({ SITE_URL: "https://marjouxsjoias.com.br" }));
import { resolveMerchantImage } from "@/lib/google-merchant-images";

const site = "https://marjouxsjoias.com.br";
const storage = "https://catalog-example.supabase.co";
const bucket = storage + "/storage/v1/object/public/ecommerce-product-images/";
const images = new Set(["/produtos/alianca.jpg", "/produtos/joias/aliança azul.png"]);

describe("Merchant image URL allowlist", () => {
  it("serves only inventoried local assets and canonicalizes absolute URLs and unicode", () => {
    expect(resolveMerchantImage("/produtos/alianca.jpg", images)).toBe(site + "/produtos/alianca.jpg");
    expect(resolveMerchantImage(site + "/produtos/alianca.jpg", images)).toBe(site + "/produtos/alianca.jpg");
    expect(resolveMerchantImage(site + ":443/produtos/alianca.jpg", images)).toBe(site + "/produtos/alianca.jpg");
    expect(resolveMerchantImage("/produtos/joias/alian%C3%A7a%20azul.png", images)).toBe(site + "/produtos/joias/alian%C3%A7a%20azul.png");
    expect(resolveMerchantImage("/produtos/missing.jpg", images)).toBeUndefined();
  });

  it("accepts only the configured public Supabase bucket, preserving the real image path", () => {
    expect(resolveMerchantImage(bucket + "id/joia%20%C3%A1gua.WEBP", images, storage + "/"))
      .toBe(bucket + "id/joia%20%C3%A1gua.WEBP");
    expect(resolveMerchantImage(bucket + "id/image.jpg", images)).toBeUndefined();
    expect(resolveMerchantImage(bucket + "id/image.jpg", images, "https://other.supabase.co")).toBeUndefined();
  });

  it("limits the final encoded image URL to 2000 characters", () => {
    const exact = "/produtos/" + "a".repeat(2000 - site.length - "/produtos/".length - ".jpg".length) + ".jpg";
    const over = exact.replace(".jpg", "a.jpg");
    expect(resolveMerchantImage(exact, new Set([exact]))).toHaveLength(2000);
    expect(resolveMerchantImage(over, new Set([over]))).toBeUndefined();
    const unicode = bucket + "id/" + "á".repeat(400) + ".jpg";
    expect(unicode.length).toBeLessThan(2000);
    expect(resolveMerchantImage(unicode, images, storage)).toBeUndefined();
  });

  it.each([
    "http://marjouxsjoias.com.br/produtos/alianca.jpg",
    "//marjouxsjoias.com.br/produtos/alianca.jpg",
    "https://evil.example/produtos/alianca.jpg",
    "https://marjouxsjoias.com.br.evil.example/produtos/alianca.jpg",
    "https://user:secret@marjouxsjoias.com.br/produtos/alianca.jpg",
    "https://marjouxsjoias.com.br:444/produtos/alianca.jpg",
    "/produtos/alianca.jpg?token=private", "/produtos/alianca.jpg#private",
    "/produtos/x/../alianca.jpg", "/produtos/./alianca.jpg",
    "/produtos/%2e%2e/alianca.jpg", "/produtos/%252e%252e/alianca.jpg",
    "/produtos/%2Falianca.jpg", "/produtos/%5calianca.jpg",
    "/produtos/%00alianca.jpg", "/produtos/%2500alianca.jpg",
    "/produtos/alianca%3f.jpg", "/produtos/alianca%23.jpg", "/produtos/%zz.jpg",
    "/produtos//alianca.jpg", "/produtos/alianca.jpg/",
    "/produtos\\alianca.jpg", "/produtos/alianca\u0000.jpg", " /produtos/alianca.jpg",
    "/images/alianca.jpg", "/produtos/picture.svg", "/produtos/picture.avif", "/produtos/document.html",
    "/produtos/placeholder.png", "/produtos/IMAGEM-EM-BREVE.png",
    "/produtos/%70laceholder.png"
  ])("rejects unsafe or unsupported local URL %s even if present in the inventory", (image) => {
    expect(resolveMerchantImage(image, new Set([...Array.from(images), image]), storage)).toBeUndefined();
  });

  it.each([
    bucket.replace("https:", "http:") + "id/a.jpg",
    bucket.replace("catalog-example", "other-project") + "id/a.jpg",
    bucket.replace("/object/public/", "/object/sign/") + "id/a.jpg",
    bucket.replace("ecommerce-product-images", "private-bucket") + "id/a.jpg",
    bucket + "id/a.jpg?token=private", bucket + "id/a.jpg#secret",
    bucket + "../other/a.jpg", bucket + "%2e%2e/other/a.jpg",
    bucket + "%252e%252e/other/a.jpg", bucket + "id%2fa.jpg",
    bucket + "id%255ca.jpg", bucket + "id/a%00.jpg", bucket + "id/a%2500.jpg",
    bucket + "/id/a.jpg", bucket + "id/placeholder.jpg", bucket + "id/a.avif",
    bucket.replace("https://", "https://secret@") + "id/a.jpg",
    bucket.replace(".co/", ".co:444/") + "id/a.jpg"
  ])("rejects unauthorized or ambiguous Storage URL %s", (image) => {
    expect(resolveMerchantImage(image, images, storage)).toBeUndefined();
  });

  it.each(["http://catalog-example.supabase.co", storage + "/path", storage + "?key=secret",
    storage + "#hash", "https://secret@catalog-example.supabase.co", storage + ":444", "invalid"])(
    "rejects invalid Storage configuration %s", (configuration) => {
      expect(resolveMerchantImage(bucket + "id/a.jpg", images, configuration)).toBeUndefined();
    }
  );
});
