import { SITE_URL } from "@/lib/seo";

const STORAGE_PATH = "/storage/v1/object/public/ecommerce-product-images/";
const IMAGE_EXTENSION = /\.(?:gif|jpe?g|png|webp)$/i;
const UNSAFE_CHARACTERS = /[\\\u0000-\u001f\u007f]/;

function decodedImagePath(path: string): string | undefined {
  try {
    const segments = path.split("/").slice(1).map((segment) => decodeURIComponent(segment));
    if (!segments.length || segments.some((segment) => !segment || segment === "." || segment === ".."
      || UNSAFE_CHARACTERS.test(segment) || /[/%?#]/.test(segment))) return undefined;
    const decoded = "/" + segments.join("/");
    if (!IMAGE_EXTENSION.test(decoded) || /placeholder|imagem-em-breve/i.test(decoded)) return undefined;
    return decoded;
  } catch {
    return undefined;
  }
}

function configuredStorageOrigin(value?: string): string | undefined {
  if (!value || value !== value.trim() || UNSAFE_CHARACTERS.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || url.search || url.hash || url.pathname !== "/") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Resolves only inventoried local assets or this project's public Storage bucket. */
export function resolveMerchantImage(
  image: string,
  localImages: ReadonlySet<string>,
  supabaseUrl?: string
): string | undefined {
  if (!image || image !== image.trim() || UNSAFE_CHARACTERS.test(image)) return undefined;
  // Inspect the original path before URL parsing can normalize dot segments.
  const match = /^(?:https:\/\/[^/?#]+)?(\/[^?#]*)$/i.exec(image);
  if (!match || image.startsWith("//")) return undefined;
  const path = decodedImagePath(match[1]);
  if (!path) return undefined;
  try {
    const url = new URL(image, SITE_URL);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return undefined;
    const local = url.origin === new URL(SITE_URL).origin && path.startsWith("/produtos/") && localImages.has(path);
    const storage = url.origin === configuredStorageOrigin(supabaseUrl) && path.startsWith(STORAGE_PATH);
    if (!local && !storage) return undefined;
    const canonicalPath = path.split("/").map(encodeURIComponent).join("/");
    const canonicalUrl = new URL(canonicalPath, url.origin).href;
    return canonicalUrl.length <= 2000 ? canonicalUrl : undefined;
  } catch {
    return undefined;
  }
}
