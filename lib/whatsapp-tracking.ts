import { categories } from "@/data/categories";
import { GA_MEASUREMENT_ID, isGoogleAnalyticsConfigured } from "@/lib/analytics";
import { CONFIRMATION_SUPPORT_WHATSAPP } from "@/lib/checkout/confirmation";
import { STORE_PHONE_HREF, WHATSAPP_NUMBER } from "@/lib/constants";
import { mayReadIdentifiers } from "@/lib/ga4-identifiers";
import { googleAdsConsentDenied } from "@/lib/google-ads-consent";
import { GOOGLE_ADS_TAG_ID, GOOGLE_TAG_READY_EVENT } from "@/lib/google-tag";

const STORE = "https://marjouxsjoias.com.br";
const destinations = {
  whatsapp: "AW-18482833340/mT-mCK7CuM8dELzPpu1E",
  phone: "AW-18482833340/uAnVCNzYu88dELzPpu1E"
} as const;
const MAX_WAIT_MS = 5000;
const DUPLICATE_MS = 600;

// Keep the historical GA4 location dimension while distinguishing each placement.
const placements = {
  floating_button: ["floating_button", "assistance"],
  home_hero: ["home", "shopping"],
  store_section: ["store_section", "store"],
  footer_phone: ["footer", "contact"],
  footer_specialist: ["footer", "assistance"],
  footer_link: ["footer", "contact"],
  help_card: ["help_card", "assistance"],
  contact_card: ["contact", "contact"],
  contact_cta: ["contact", "contact"],
  services_top: ["services", "services"],
  services_bottom: ["services", "services"],
  about: ["about", "store"],
  size_guide: ["size_guide", "sizing"],
  product_quote: ["product_page", "quote"],
  product_mobile: ["product_page", "quote"],
  product_help: ["product_page", "product_inquiry"],
  related_products: ["related_products", "quote"],
  warranty: ["warranty", "returns"],
  order_support: ["order_support", "after_sales"]
} as const;
type Placement = keyof typeof placements;

const publicPaths = new Set([
  "/", "/produtos", "/categorias", "/contato", "/sobre", "/ajuda", "/servicos",
  "/garantia-e-trocas", "/guia-de-tamanhos", "/perguntas-frequentes", "/cuidados-com-joias",
  "/politica-de-entrega", "/politica-de-pagamento", "/politica-de-privacidade",
  "/termo-de-garantia", "/trocas-e-devolucoes", "/carrinho", "/checkout", "/acompanhar-pedido",
  "/pedido/confirmacao", "/pedido/acompanhamento",
  ...categories.flatMap(({ slug }) => ["/" + slug, "/categorias/" + slug])
]);

function sourcePage(path: string) {
  if (publicPaths.has(path) || /^\/aneis\/(ouro-18k|prata-950)(\/(masculino|feminino|perola|formatura))?$/.test(path)) return path;
  // Never send a user-controlled slug, order reference or other arbitrary path.
  if (/^\/produtos\/[^/]+$/.test(path)) return "/produtos/[slug]";
  return null;
}

function whatsappPlacement(anchor: HTMLAnchorElement, page: string): Placement | null {
  // Read only the origin and destination path. The query can contain a private message.
  if (anchor.origin !== "https://wa.me" || anchor.username || anchor.password) return null;
  if (anchor.pathname === "/" + CONFIRMATION_SUPPORT_WHATSAPP) {
    return page === "/pedido/confirmacao" || page === "/pedido/acompanhamento" ? "order_support" : null;
  }
  if (anchor.pathname !== "/" + WHATSAPP_NUMBER) return null;
  const position = anchor.dataset.whatsappPosition;
  if (!position) return page === "/garantia-e-trocas" ? "warranty" : null;
  return Object.prototype.hasOwnProperty.call(placements, position) ? position as Placement : null;
}

function permissions() {
  try {
    const privacy = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (privacy.globalPrivacyControl || navigator.doNotTrack === "1") return { ads: false, ga: false };
    const disabled = (id: string) => Reflect.get(window, "ga-disable-" + id) === true;
    return {
      ads: !disabled(GOOGLE_ADS_TAG_ID) && !googleAdsConsentDenied(window.dataLayer),
      ga: isGoogleAnalyticsConfigured() && !disabled(GA_MEASUREMENT_ID) && mayReadIdentifiers(window, {})
    };
  } catch {
    return { ads: false, ga: false };
  }
}

type Click =
  | { channel: "whatsapp"; page: string; position: Placement; product?: string }
  | { channel: "phone"; page: string; position: "contact_landline" | "footer_landline" };

function getContactClick(anchor: HTMLAnchorElement, page: string): Click | null {
  if (anchor.protocol === "tel:") {
    const position = anchor.dataset.phonePosition;
    if (anchor.href !== STORE_PHONE_HREF) return null;
    if (position === "footer_landline" || (position === "contact_landline" && page === "/contato")) {
      return { channel: "phone", page, position };
    }
    return null;
  }

  const position = whatsappPlacement(anchor, page);
  if (!position) return null;
  const id = anchor.dataset.whatsappItem ?? (page === "/produtos/[slug]"
    ? document.querySelector<HTMLElement>("[data-pdp-actions]")?.dataset.whatsappProduct : undefined);
  const product = id && /^[a-z0-9_-]{1,100}$/i.test(id) && !/^(?:MJ-\d+|\d{8,})$/i.test(id) ? id : undefined;
  return { channel: "whatsapp", page, position, product };
}

function send(click: Click, allowed: ReturnType<typeof permissions>) {
  const { page } = click;
  // Override automatic page fields for this event only, never the shared tag.
  const safePage = { page_location: STORE + page, page_referrer: "", page_title: page };
  const emit = (name: string, params: Record<string, string>) => {
    try {
      window.gtag?.("event", name, { ...safePage, ...params });
    } catch {
      // A failed tag must never interrupt navigation or trigger a blind retry.
    }
  };
  if (allowed.ads) emit("conversion", { send_to: destinations[click.channel] });
  if (allowed.ga) {
    if (click.channel === "phone") {
      emit("phone_click", {
        send_to: GA_MEASUREMENT_ID, button_position: click.position,
        source_page: page, commercial_context: "store_call"
      });
      return;
    }
    const { position, product } = click;
    const [location, context] = placements[position];
    emit("whatsapp_click", {
      send_to: GA_MEASUREMENT_ID, location, button_position: position,
      source_page: page, commercial_context: context, ...(product && { item_id: product })
    });
    // Preserve the distinct, pre-existing contact report on /contato only.
    if (location === "contact") emit("contact_click", { send_to: GA_MEASUREMENT_ID, method: "whatsapp", location });
  }
}

export function observeContactClicks() {
  if (process.env.NODE_ENV !== "production" || window.location.origin !== STORE) return;

  const recent = new WeakMap<HTMLAnchorElement, number>();
  const pending = new Map<Click, { expires: number; allowed: ReturnType<typeof permissions> }>();
  let timer: number | undefined;

  function flush() {
    const current = permissions();
    pending.forEach(({ expires, allowed }, click) => {
      // Recheck revocations without ever adding permissions after the click.
      allowed.ads &&= current.ads;
      allowed.ga &&= current.ga;
      if (Date.now() >= expires || !(allowed.ads || allowed.ga)) {
        pending.delete(click);
      } else if (window.marjouxsGoogleTagReady && typeof window.gtag === "function") {
        pending.delete(click);
        send(click, allowed);
      }
    });
    if (pending.size === 0) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }

  function handle(event: MouseEvent) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "click" ? 0 : 1)) return;
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
    const page = sourcePage(window.location.pathname);
    if (!anchor || !page) return;
    const click = getContactClick(anchor, page);
    if (!click || (click.channel === "phone" && event.type !== "click")) return;
    const now = Date.now();
    if (now - (recent.get(anchor) ?? -Infinity) < DUPLICATE_MS) return;
    recent.set(anchor, now);
    const allowed = permissions();
    allowed.ads &&= click.channel === "phone"
      ? process.env.NEXT_PUBLIC_GOOGLE_ADS_PHONE_ENABLED === "true"
      : process.env.NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_ENABLED === "true";
    if (!(allowed.ads || allowed.ga)) return;

    pending.set(click, { expires: now + MAX_WAIT_MS, allowed });
    flush();
    if (pending.size && timer === undefined) timer = window.setInterval(flush, 200);
  }

  document.addEventListener("click", handle);
  document.addEventListener("auxclick", handle);
  window.addEventListener(GOOGLE_TAG_READY_EVENT, flush);
  window.addEventListener("marjouxs:consent-changed", flush);
  return () => {
    document.removeEventListener("click", handle);
    document.removeEventListener("auxclick", handle);
    window.removeEventListener(GOOGLE_TAG_READY_EVENT, flush);
    window.removeEventListener("marjouxs:consent-changed", flush);
    window.clearInterval(timer);
    pending.clear();
  };
}
