export const WHATSAPP_NUMBER = "5511915818241";
export const STORE_PHONE = { number: "+551151945314", display: "(11) 5194-5314" } as const;
export const STORE_PHONE_HREF = "tel:" + STORE_PHONE.number;
export const STORE_NAME = "Marjouxs";
export const STORE_ADDRESS = {
  street: "Avenida João Manoel, 600",
  complement: "Prédio JM 600 - Térreo",
  unit: "Loja 05",
  city: "Arujá",
  state: "SP",
  postalCode: "07400610"
} as const;

export const paymentOptions = [
  "Pix",
  "Cartão de crédito",
  "Cartão de débito",
  "Dinheiro na retirada",
  "Combinar pelo WhatsApp"
];
