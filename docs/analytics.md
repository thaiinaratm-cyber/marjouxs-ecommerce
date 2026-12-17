# Google Analytics 4

## Configuração

Defina o Measurement ID do fluxo Web do GA4 no ambiente local e na hospedagem:

```env
NEXT_PUBLIC_GA_MEASUREMENT_ID=G-XXXXXXXXXX
GA4_API_SECRET=seu-segredo-do-measurement-protocol
```

Use `.env.local` no desenvolvimento e as variáveis de ambiente do Netlify em produção. O Measurement ID é público; `GA4_API_SECRET` é privado e usado somente pelo servidor. Quando o Measurement ID está ausente ou inválido, os eventos do navegador permanecem inativos e o envio da outbox falha com diagnóstico. A Google Tag compartilhada continua carregando o Google Ads; veja `docs/google-ads.md`.

## Eventos implementados

- `page_view`: navegações iniciais e client-side do App Router, sem duplicação automática.
- `view_item`: visualização da página individual, com dados comerciais do produto.
- `select_item`: clique em card, imagem, nome ou CTA de produto, com lista e origem.
- `search`: busca submetida no cabeçalho ou concluída após debounce no catálogo.
- `category_click`: clique em categoria na Home, mega menu, menu mobile, páginas e rodapé.
- `whatsapp_click`: clique nos CTAs de WhatsApp, identificado apenas pela localização no site.
- `directions_click`: clique em “Como chegar”.
- `size_guide_click`: acesso ao guia de tamanhos, com produto quando aplicável.
- `contact_click`: WhatsApp, Instagram, e-mail e direções na página de contato.

`service_contact_click` também está disponível para um CTA futuro ligado a um serviço específico. Os CTAs gerais atuais de Serviços usam `whatsapp_click`, pois não representam um serviço individual.

Os itens de e-commerce usam `currency: BRL` e, quando disponíveis, `item_id`, `item_name`, categoria, subcategoria, material e preço. Nenhum evento envia nome de cliente, telefone, e-mail, endereço, conteúdo de mensagem, CPF ou dados de pagamento.

## Eventos do checkout

O checkout dispara:

- `add_to_cart`
- `view_cart`
- `remove_from_cart`
- `begin_checkout`
- `add_payment_info`
- `add_shipping_info`

`purchase` não é disparado pelo redirect nem pelo navegador. A confirmação validada da InfinitePay cria um evento único `ga4_purchase` no outbox. A Scheduled Function do Netlify o envia pelo Measurement Protocol com `transaction_id = order_number`; o `UNIQUE(order_id, event_type)` e as RPCs de claim/complete evitam duplicação lógica. O payload contém somente dados comerciais do pedido, sem nome, telefone, e-mail, CPF, endereço ou gravações.

## Correção local do GA4 — base b3c3502, 24/11/2026

Implementada em cópia isolada, sem commit, push, deploy, migration ou alteração de dados. Não altera a cobrança da InfinitePay, a confirmação de pagamento, o catálogo, o feed Merchant ou a conversão direta do Google Ads.

### Identificadores e consentimento

`getGoogleAnalyticsIdentifiers()` agora é assíncrona e delega a `lib/ga4-identifiers.ts`. O helper consulta `gtag('get', measurementId, 'client_id', callback)` e `session_id` para o fluxo configurado, em produção `G-PKW7PX2BWK`. Não interpreta cookies: GS1, GS2 e múltiplas propriedades passam pela API oficial. Não lê IDs da URL nem gera substitutos a partir do pedido, relógio ou aleatoriedade.

O prazo total é 250 ms, incluindo espera pela tag (polling de 25 ms) e callbacks. Sem tag, bloqueador, callback, ID válido ou configuração, retorna IDs nulos/parciais; callbacks atrasados não modificam o resultado. O checkout aguarda esse resultado dentro da trava já existente e revalida a tentativa antes de solicitar o pagamento. Falta de analytics não impede a compra.

Comando público de consentimento `analytics_storage: denied` impede a captura. O helper reavalia comandos `default`/`update` durante callbacks e conclusão, e oferece um gate opcional para futura CMP. Ele não emite consentimento e não trata estado desconhecido como autorização: nesse caso depende da resposta da API Google. Não existe CMP nem consentimento persistido neste modelo. Revogação após a captura e retomada de pedido que já tenha IDs armazenados não são propagadas ao worker. Portanto isto não constitui suporte completo a consentimento/revogação; exigiria trabalho separado. IDs nulos por timeout e IDs nulos por recusa não podem ser distinguidos pelo banco atual.

### Valor da compra

`lib/checkout/ga4-purchase.ts` monta o payload exclusivamente com o snapshot persistido do pedido pago, nunca com preço atual do catálogo nem parâmetros enviados pela URL. Valida centavos inteiros seguros, quantidades positivas e:

```text
subtotal de cada item = unit_price_cents × quantity
soma dos subtotais dos itens = subtotal_cents do pedido
total_cents = subtotal_cents + shipping_cents − discount_cents
purchase.value = soma dos subtotais dos itens / 100
purchase.shipping = shipping_cents / 100
```

Exemplo: itens de R$ 500,00 e frete de R$ 28,85 produzem `value: 500` e `shipping: 28.85`; o total cobrado continua R$ 528,85. A conversão direta Ads mantém seu valor anterior, sem alteração.

Os preços unitários do pedido já incluem promoções do catálogo. O checkout atual grava `discount_cents = 0`; não há contrato de alocação de cupom/desconto adicional entre itens e frete. Quando um pedido apresenta desconto adicional não zero, o envio falha com `ga4_discount_unresolved`, sem rateio inventado. Não há campo separado de imposto ou divisão de pagamentos nesse modelo. Não se deduz imposto presumido do preço; uma diferença financeira sem representação no snapshot é rejeitada. Cupom, taxa, `new_customer`, avaliações e dados inexistentes não são fabricados.

### Envio e outbox

O worker continua consultando somente `payment_status = paid`; o mapper também valida o status. `transaction_id` continua sendo o `order_number` persistido. `timestamp_micros` vem de `paid_at` e permanece igual em retries. Eventos com data futura ou anterior a 72 horas não são enviados: ficam com `ga4_timestamp_out_of_window`, sem substituir a data original pela hora da tentativa.

Sem `client_id` real válido, o evento recebe `ga4_client_id_missing` e não é enviado. Com cliente real e sessão ausente, é enviado sem `session_id`, sem promessa de atribuição à sessão. Sessão preenchida mas inválida produz `ga4_identifiers_invalid`. Erros de snapshot, configuração, consulta e transporte têm códigos sanitizados. Não são persistidos URL com segredo, corpo do provedor nem dados pessoais.

`ecommerce_complete_outbox` só é chamado após resposta HTTP 2xx e exige o token do lock. HTTP 2xx comprova apenas recebimento do transporte, não ingestão ou atribuição no GA4. O sinal de timeout HTTP permanece em 10 segundos. Falha de validação ou envio usa `ecommerce_fail_outbox`, mantendo o evento para diagnóstico; nunca é marcada como entrega bem-sucedida.

A implementação preserva o protocolo existente de claim/complete/fail e não altera SQL. Os documentos versionados descrevem `UNIQUE(order_id, event_type)`, claim com `FOR UPDATE SKIP LOCKED`, tokens de lock, recuperação de locks após 10 minutos e backoff de 30 segundos até 1 hora. Isso é evidência do contrato versionado, não uma consulta ao banco atual. Falha de rede após o Google receber o evento ou falha do complete pode causar nova transmissão. O número de pedido estável permite deduplicação de compra pelo Google; não é garantia de entrega exatamente uma vez.

**Pendência estrutural:** o claim existente não limita tentativas. Falhas permanentes continuam elegíveis e podem consumir RPCs, leituras do Supabase e execuções Netlify indefinidamente; sem IDs/data válida, o novo código impede a chamada ao Google, mas não esse consumo. Não reativar/reprocessar compras históricas em massa. A proposta separada está em `docs/ga4-outbox-proposal.md` e não foi aplicada.

O `engagement_time_msec: 100` é uma constante herdada da implementação anterior, não duração real medida nesta correção. Não foram adicionadas medidas de engajamento fictícias nem novas tags. Atribuição de sessão depende também das janelas do Measurement Protocol e da sessão real; o ID correto não garante atribuição de pagamentos tardios.

### Integração e validação futuras

1. Após autorização e restabelecimento da Netlify, confirmar o HEAD de produção e integrar apenas os arquivos GA4 da cópia isolada. Em `app/checkout/page.tsx`, incorporar somente o await e a verificação da tentativa; não substituir o arquivo inteiro se houver mudanças paralelas.
2. Preservar as correções pendentes do Merchant, as alterações de checkout/pagamento e a conversão Ads. Reexecutar os testes na versão combinada; aprovação desta cópia não valida automaticamente a combinação.
3. Antes de ativar o worker, revisar em leitura os estados/idades/motivos da outbox e os contratos SQL. Decidir separadamente a autorização da proposta de quarentena e tentativas limitadas. Não reabrir eventos concluídos ou criar eventos para pedidos antigos.
4. Em navegador real, conferir IDs do fluxo correto, ausência de duplicação da tag, bloqueadores, tag tardia e negativa de consentimento. Validar payload sintético apenas no endpoint de validação do Google, nunca enviar compra fictícia ao endpoint de coleta da propriedade de produção.
5. Confirmar uma compra real somente com autorização ou observar uma compra legítima: snapshot → confirmação InfinitePay → outbox → GA4/DebugView/relatórios. Conferir valor sem frete, transaction_id, sessão e ausência de duplicação. Verificar Ads separadamente e evitar configurar duas ações primárias para a mesma compra sem revisar a estratégia.
6. Fazer smoke de catálogo, carrinho, checkout, feed, sitemap e robots na publicação autorizada. Esta etapa não executou compra, pagamento, evento real GA4 ou mutation de banco.

Referências oficiais: [gtag get](https://developers.google.com/tag-platform/gtagjs/reference#get), [purchase](https://developers.google.com/analytics/devguides/collection/ga4/reference/events#purchase), [timestamps e limites do Measurement Protocol](https://developers.google.com/analytics/devguides/collection/protocol/ga4/sending-events), [atribuição de sessão](https://developers.google.com/analytics/devguides/collection/protocol/ga4/use-cases#session_attribution).

## Teste no DebugView

1. Configure um fluxo Web no GA4 e copie o ID `G-...`.
2. Adicione o ID ao `.env.local` e reinicie `npm run dev`.
3. Abra o site em uma janela sem bloqueador de anúncios.
4. No GA4, acesse **Administrador > Exibição de dados > DebugView**.
5. Navegue pelo site e clique nos elementos que deseja validar.
6. Abra cada evento no DebugView para conferir parâmetros como `location`, `source`, `item_id` e `item_list_name`.

Em desenvolvimento, a configuração envia `debug_mode: true`. Para confirmar a principal conversão atual, clique em qualquer CTA do WhatsApp e procure `whatsapp_click`. Para produto, abra uma página individual e procure `view_item`; volte à lista e clique em um card para conferir `select_item`.

## Eventos principais

Marque manualmente no GA4 como evento principal:

- Agora: `whatsapp_click`.
- Pagamento aprovado: `purchase`.
- Opcionalmente: `directions_click` e `service_contact_click`.

A camada central permite incluir uma futura decisão de consentimento dentro de `trackEvent` e do componente de carregamento, sem reescrever os componentes instrumentados.
