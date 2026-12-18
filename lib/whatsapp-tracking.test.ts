import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { observeContactClicks } from "./whatsapp-tracking";
import { WHATSAPP_NUMBER } from "./constants";
import { CONFIRMATION_SUPPORT_WHATSAPP } from "./checkout/confirmation";

const root = "https://marjouxsjoias.com.br";
const ads = "AW-18482833340/mT-mCK7CuM8dELzPpu1E";
const ga = "G-LOCALQA123";
const tag = vi.fn();
let start: typeof observeContactClicks;
let stop: ReturnType<typeof start>;
let layer: unknown[];
let events: Map<string, (event: object) => void>;
let anchor: ReturnType<typeof link>;

function link(position = "floating_button") {
  return {
    origin: "https://wa.me", pathname: "/" + WHATSAPP_NUMBER,
    dataset: { whatsappPosition: position, whatsappItem: undefined as string | undefined }
  };
}

class Target {
  closest() { return anchor; }
}
function click(options = {}, type = "click") {
  events.get(type)?.({ type, target: new Target(), isTrusted: true, button: 0, ...options });
}
function calls(name: string) {
  return tag.mock.calls.filter(([action, event]) => action === "event" && event === name);
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", ga);
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED", "false");
  anchor = link();
  layer = [];
  events = new Map();
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("document", {
    addEventListener: (name: string, handler: (e: object) => void) => events.set(name, handler),
    removeEventListener: (name: string) => events.delete(name),
    querySelector: () => ({ dataset: { whatsappProduct: "anel-da-pagina" } })
  });
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location: { origin: root, pathname: "/", search: "?token=PRIVATE", hash: "#PRIVATE" },
    gtag: tag, dataLayer: layer, marjouxsGoogleTagReady: true, setInterval, clearInterval
  }));
  start = (await import("./whatsapp-tracking")).observeContactClicks;
  stop = start();
});

afterEach(() => {
  stop?.();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("WhatsApp – conversão de contato isolada", () => {
  it("só registra o clique real, nunca Compra, mesmo com a Compra desligada", () => {
    expect(tag).not.toHaveBeenCalled();
    click();
    expect(calls("conversion")).toHaveLength(1);
    expect(calls("conversion")[0][2]).toEqual({
      send_to: ads, page_location: root + "/", page_referrer: "", page_title: "/"
    });
    expect(calls("whatsapp_click")[0][2]).toMatchObject({
      send_to: ga, location: "floating_button", button_position: "floating_button",
      source_page: "/", commercial_context: "assistance"
    });
    expect(tag).toHaveBeenCalledTimes(2);
  });

  it.each(["false", "", "TRUE", "1"])("a chave Ads %s não habilita conversões ou desliga GA4", value => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_ENABLED", value);
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED", "true");
    click();
    expect(calls("conversion")).toHaveLength(0);
    expect(calls("whatsapp_click")).toHaveLength(1);
  });

  it.each(["http://localhost:3000", "https://deploy-preview--marjouxs.netlify.app", "https://marjouxsjoias.com.br.example.org"])("não instala observador em %s", origin => {
    stop?.();
    Object.assign(window.location, { origin });
    stop = start();
    click();
    expect(tag).not.toHaveBeenCalled();
  });

  it("ignora ativação sintética, cancelada, outros botões e links alheios", () => {
    click({ isTrusted: false });
    click({ defaultPrevented: true });
    click({ button: 2 }, "auxclick");
    click({ button: 1 });
    anchor.origin = "https://wa.me.outro.com";
    click();
    anchor = link();
    anchor.pathname = "/5511999999999";
    click();
    anchor = link("texto-livre");
    click();
    anchor = link();
    window.location.pathname = "/admin/pedidos";
    click();
    expect(tag).not.toHaveBeenCalled();
  });

  it("deduplica acionamentos rápidos do mesmo link e admite outra interação intencional", () => {
    click();
    click();
    vi.advanceTimersByTime(700);
    click({ button: 1 }, "auxclick");
    expect(calls("conversion")).toHaveLength(2);
    expect(calls("whatsapp_click")).toHaveLength(2);
  });

  it("aguarda a tag, conserva a origem e nunca repete após outra notificação", () => {
    window.marjouxsGoogleTagReady = false;
    window.location.pathname = "/servicos";
    anchor = link("services_bottom");
    click();
    window.location.pathname = "/";
    vi.advanceTimersByTime(1100);
    expect(tag).not.toHaveBeenCalled();
    window.marjouxsGoogleTagReady = true;
    window.dispatchEvent(new Event("marjouxs:google-tag-ready"));
    window.dispatchEvent(new Event("marjouxs:google-tag-ready"));
    vi.advanceTimersByTime(6000);
    expect(calls("conversion")).toHaveLength(1);
    expect(calls("whatsapp_click")).toHaveLength(1);
    expect(calls("whatsapp_click")[0][2].source_page).toBe("/servicos");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("descarta sem persistência quando a tag não chega ou ao desmontar", () => {
    window.gtag = undefined;
    click();
    vi.advanceTimersByTime(5500);
    expect(vi.getTimerCount()).toBe(0);
    click();
    stop?.();
    window.gtag = tag;
    window.dispatchEvent(new Event("marjouxs:google-tag-ready"));
    vi.advanceTimersByTime(6000);
    expect(tag).not.toHaveBeenCalled();
  });

  it("não lança nem tenta retransmitir em falha da tag", () => {
    tag.mockImplementationOnce(() => { throw Error("blocked"); });
    expect(() => click()).not.toThrow();
    vi.advanceTimersByTime(9000);
    expect(calls("conversion")).toHaveLength(1);
    expect(calls("whatsapp_click")).toHaveLength(1);
  });

  it.each([
    [{ ad_storage: "denied" }, 0, 1],
    [{ ad_user_data: "denied" }, 0, 1],
    [{ analytics_storage: "denied" }, 1, 0],
    [{ analytics_storage: "denied", ad_storage: "denied" }, 0, 0],
    [null, 0, 0]
  ] as const)("respeita o consentimento por destino %j", (settings, adsCount, gaCount) => {
    layer.push(["consent", "update", settings]);
    click();
    expect(calls("conversion")).toHaveLength(adsCount);
    expect(calls("whatsapp_click")).toHaveLength(gaCount);
  });

  it("não envia clique anterior à permissão nem após revogação", () => {
    window.marjouxsGoogleTagReady = false;
    layer.push(["consent", "default", { ad_user_data: "denied" }]);
    click();
    layer.push(["consent", "update", { ad_user_data: "granted", analytics_storage: "denied" }]);
    window.marjouxsGoogleTagReady = true;
    window.dispatchEvent(new Event("marjouxs:google-tag-ready"));
    expect(tag).not.toHaveBeenCalled();
  });

  it.each([{ doNotTrack: "1" }, { globalPrivacyControl: true }])("respeita privacidade do navegador %j", signal => {
    vi.stubGlobal("navigator", signal);
    click();
    expect(tag).not.toHaveBeenCalled();
  });

  it("preserva o evento de contato já existente somente no GA4", () => {
    window.location.pathname = "/contato";
    anchor = link("contact_card");
    click();
    expect(calls("contact_click")).toHaveLength(1);
    expect(calls("contact_click")[0][2]).toMatchObject({ send_to: ga, method: "whatsapp", location: "contact" });
    expect(calls("whatsapp_click")).toHaveLength(1);
    expect(calls("conversion")).toHaveLength(1);
  });

  it("identifica o item relacionado em vez do produto pai sem usar URL ou mensagem", () => {
    window.location.pathname = "/produtos/PRIVATE";
    anchor = link("related_products");
    anchor.dataset.whatsappItem = "anel-123";
    Object.assign(anchor, { href: "https://wa.me/PRIVATE?text=PRIVATE" });
    click();
    expect(calls("whatsapp_click")[0][2]).toMatchObject({ item_id: "anel-123", source_page: "/produtos/[slug]" });
    expect(JSON.stringify(tag.mock.calls)).not.toMatch(/PRIVATE|anel-da-pagina|55119|transaction_id|value|currency/);
  });

  it.each(["/pedido/confirmacao", "/pedido/acompanhamento", "/garantia-e-trocas"])("mede link simples de %s sem referência de pedido", path => {
    window.location.pathname = path;
    anchor = link("");
    if (path.startsWith("/pedido/")) anchor.pathname = "/" + CONFIRMATION_SUPPORT_WHATSAPP;
    Object.assign(anchor, { search: "?text=Pedido%20MJ-0000123" });
    click();
    expect(calls("whatsapp_click")[0][2].button_position).toBe(path.startsWith("/pedido/") ? "order_support" : "warranty");
    expect(JSON.stringify(tag.mock.calls)).not.toMatch(/PRIVATE|MJ-|55119|token/);
  });
});

describe("Telefone fixo e WhatsApp – observador de contatos compartilhado", () => {
  const phoneAds = "AW-18482833340/uAnVCNzYu88dELzPpu1E";
  const phoneHref = "tel:+551151945314";

  function landline(position = "footer_landline", href = phoneHref) {
    return Object.assign(link(""), {
      protocol: "tel:", href, origin: "null", pathname: href.slice(4),
      dataset: { phonePosition: position }
    });
  }

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PHONE_ENABLED", "true");
    anchor = landline();
  });

  it.each([
    ["contact_landline", "/contato", "/contato"],
    ["footer_landline", "/produtos/PRIVATE", "/produtos/[slug]"],
    ["footer_landline", "/pedido/confirmacao", "/pedido/confirmacao"]
  ])("mede somente o clique no fixo em %s de %s", (position, path, page) => {
    window.location.pathname = path;
    anchor = landline(position);
    expect(tag).not.toHaveBeenCalled();
    const preventDefault = vi.fn();
    click({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    const safe = { page_location: root + page, page_title: page, page_referrer: "" };
    expect(tag.mock.calls).toEqual([
      ["event", "conversion", { ...safe, send_to: phoneAds }],
      ["event", "phone_click", { ...safe, send_to: ga, button_position: position, source_page: page, commercial_context: "store_call" }]
    ]);
    expect(JSON.stringify(tag.mock.calls)).not.toMatch(/PRIVATE|5511|tel:|transaction_id|value|currency|item_id|whatsapp|purchase/);
  });

  it.each([
    ["footer_landline", "tel:+5511915818241"],
    ["footer_landline", "tel:+5511999999999"],
    ["footer_landline", phoneHref + "?text=PRIVATE"],
    ["footer_landline", phoneHref + ";ext=123"],
    ["unknown", phoneHref],
    ["contact_landline", phoneHref]
  ])("rejeita posições e destinos não autorizados (%s, %s)", (position, href) => {
    anchor = landline(position, href);
    click();
    expect(tag).not.toHaveBeenCalled();
  });

  it("ignora clique artificial, cancelado, botão auxiliar e painel administrativo", () => {
    click({ isTrusted: false });
    click({ defaultPrevented: true });
    click({ button: 1 }, "auxclick");
    window.location.pathname = "/admin/pedidos";
    click();
    expect(tag).not.toHaveBeenCalled();
  });

  it.each([
    ["true", "false", [phoneAds]],
    ["false", "true", [ads]],
    ["", "false", []],
    ["true", "true", [phoneAds, ads]]
  ] as const)("respeita chaves independentes telefone=%s e WhatsApp=%s", (phone, whatsapp, expected) => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PHONE_ENABLED", phone);
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_ENABLED", whatsapp);
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED", "true");
    click();
    click();
    anchor = link("footer_phone");
    click();
    click();
    expect(calls("conversion").map(c => c[2].send_to)).toEqual(expected);
    expect(calls("phone_click")).toHaveLength(1);
    expect(calls("whatsapp_click")).toHaveLength(1);
    expect(calls("purchase")).toHaveLength(0);
  });

  it.each([
    [{ ad_user_data: "denied" }, 0, 1],
    [{ analytics_storage: "denied" }, 1, 0],
    [{ ad_storage: "denied", analytics_storage: "denied" }, 0, 0]
  ] as const)("respeita o consentimento do fixo por canal %j", (settings, a, g) => {
    layer.push(["consent", "update", settings]);
    click();
    expect(calls("conversion")).toHaveLength(a);
    expect(calls("phone_click")).toHaveLength(g);
  });

  it("preserva os destinos de cliques simultâneos e a origem quando a tag demora", () => {
    window.marjouxsGoogleTagReady = false;
    click();
    click();
    anchor = link("footer_phone");
    click();
    window.location.pathname = "/contato";
    expect(tag).not.toHaveBeenCalled();
    window.marjouxsGoogleTagReady = true;
    window.dispatchEvent(new Event("marjouxs:google-tag-ready"));
    window.dispatchEvent(new Event("marjouxs:google-tag-ready"));
    vi.advanceTimersByTime(6000);
    expect(calls("conversion").map(c => c[2].send_to)).toEqual([phoneAds, ads]);
    expect(calls("phone_click")[0][2].source_page).toBe("/");
    expect(tag).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("não envia após revogação durante a espera", () => {
    window.marjouxsGoogleTagReady = false;
    click();
    layer.push(["consent", "update", { ad_storage: "denied", analytics_storage: "denied" }]);
    window.dispatchEvent(new Event("marjouxs:consent-changed"));
    window.marjouxsGoogleTagReady = true;
    vi.advanceTimersByTime(6000);
    expect(tag).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("não interrompe o link sem tag ou com uma tag que lança erro", () => {
    const preventDefault = vi.fn();
    window.gtag = undefined;
    click({ preventDefault });
    vi.advanceTimersByTime(6000);
    expect(tag).not.toHaveBeenCalled();
    window.gtag = tag;
    tag.mockImplementationOnce(() => { throw Error("offline"); });
    expect(() => click({ preventDefault })).not.toThrow();
    vi.advanceTimersByTime(6000);
    expect(calls("conversion")).toHaveLength(1);
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
