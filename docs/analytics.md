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
- `whatsapp_click`: clique em link comercial de WhatsApp, com posição, página, contexto e ID público quando disponível.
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

Em desenvolvimento, a configuração envia `debug_mode: true`. A medição de WhatsApp depende das condições de produção descritas abaixo. Para produto, abra uma página individual e procure `view_item`; volte à lista e clique em um card para conferir `select_item`.

## Eventos principais

Marque manualmente no GA4 como evento principal:

- Agora: `whatsapp_click`.
- Pagamento aprovado: `purchase`.
- Opcionalmente: `directions_click` e `service_contact_click`.

A camada central permite incluir uma futura decisão de consentimento dentro de `trackEvent` e do componente de carregamento, sem reescrever os componentes instrumentados.

## Cliques de WhatsApp e telefone fixo

Um clique indica intenção de abrir o WhatsApp ou iniciar uma ligação. Não confirma conversa, chamada atendida, pedido ou venda. Os dois canais usam o mesmo observador e a tag global existente. O navegador controla a abertura do link nativo sem depender da tag.

### Ativação independente

Configure somente em Production na Netlify, antes de um build autorizado. Não altere as variáveis de Compra nem o fluxo GA4 existente.

| Canal | Chave pública de build | Destino direto do Ads | Evento GA4 |
| --- | --- | --- | --- |
| WhatsApp | `NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_ENABLED=true` | `AW-18482833340/mT-mCK7CuM8dELzPpu1E` | `whatsapp_click` |
| Fixo | `NEXT_PUBLIC_GOOGLE_ADS_PHONE_ENABLED=true` | `AW-18482833340/uAnVCNzYu88dELzPpu1E` | `phone_click` |

- Cada chave controla apenas a conversão direta do seu canal. Ausente ou diferente de `true`, desativa essa conversão. O observador só é instalado em build de produção na origem `https://marjouxsjoias.com.br`. Os eventos do GA4 dependem de `NEXT_PUBLIC_GA_MEASUREMENT_ID`.
- Nenhum clique envia valor monetário, moeda ou ID de transação. Manter a ação telefônica como secundária no Google Ads. Contagem, categoria e otimização pertencem à conta. Não importar os eventos do GA4 como novas conversões do Ads.
- Para interromper uma ação direta, desative a respectiva chave e gere novo build. Para desfazer toda a mudança, restaure o deploy anterior e alinhe a branch em uma publicação autorizada. Não há migration.

### Ligação para a loja

Os dois links usam `tel:+551151945314` e a constante pública do fixo em `lib/constants.ts`. O campo `telephone` da loja no JSON-LD usa o mesmo número. O celular permanece nos links de WhatsApp.

No GA4, `phone_click` descreve a página sanitizada, o contexto `store_call` e a posição `contact_landline` em Contato ou `footer_landline` no rodapé. Não contém telefone, mensagem, URL de destino, parâmetro da URL, produto ou referência de pedido. A posição histórica de WhatsApp `footer_phone` continua sob `whatsapp_click`. Não use o nome da posição isolado para identificar o canal.

### Campos do GA4 e cobertura

O único `whatsapp_click` por interação inclui `location` (grupo histórico), `source_page`, `button_position`, `commercial_context` e, quando disponível, `item_id` do catálogo público. Nos produtos a origem é o modelo da rota e o item vem da peça exibida ou do cartão clicado. O evento `contact_click` já usado pelos dois links de contato é mantido no GA4, sem gerar outra conversão do Ads.

| Local | Posições |
| --- | --- |
| Globais | floating_button, footer_phone, footer_specialist, footer_link |
| Início e ajuda compartilhada | home_hero, store_section, help_card |
| Produto e relacionados | product_quote, product_mobile, product_help, related_products |
| Contato e serviços | contact_card, contact_cta, services_top, services_bottom |
| Institucionais e pós-venda | about, size_guide, warranty, order_support |

O cabeçalho e a grade de categorias não têm CTA próprio. Nas categorias valem os links globais existentes. Para novos pontos, registre a posição em `lib/whatsapp-tracking.ts` e marque o link com `createWhatsappClickEvent` ou `data-whatsapp-position`. Não dispare o evento em outro manipulador.

### Consentimento e privacidade

Somente cliques nativos confiáveis em destinos comerciais permitidos são elegíveis. Os dois canais compartilham o mesmo controle de consentimento e filas em memória. A abertura é nativa. O mesmo link tem uma proteção de 600 ms contra duplo acionamento. Sem tag pronta, o clique fica até cinco segundos na memória da página, sem armazenamento persistente. Após o primeiro envio não há retentativa, mesmo que a função lance erro. Uma chamada não comprova recebimento pela plataforma.

O observador verifica os comandos públicos de consentimento por destino antes de aguardar e de enviar, além de GPC, DNT e opt-out. Não gera permissões. Sem sinal explícito, vale a política da tag compartilhada. Não é uma plataforma de consentimento. A nova instrumentação não lê a mensagem nem transmite telefone, destino do link, parâmetros, fragmentos, dados do pedido ou valor.

Antes de ativar, confira no fluxo Web do GA4 a medição otimizada de cliques de saída. O evento automático `click` pode coletar `link_url`, incluindo o texto predefinido. Audite e, se necessário, desligue a coleta automática de cliques de saída ou aplique uma configuração de privacidade aprovada antes de publicar. A coleta automática funciona separadamente dos dois eventos personalizados. Confira também as dimensões personalizadas necessárias aos relatórios. Nenhuma configuração de conta é feita por este código.

### Validação futura

1. No Tag Assistant, conecte a loja após a publicação autorizada. Confirme uma única tag global e ausência de conversões de contato na navegação.
2. Acompanhe um clique legítimo por canal, com consentimento. Conforme o link, confira o destino direto correto e um único `whatsapp_click` ou `phone_click` no GA4. Verifique a abertura do aplicativo esperado, a posição e a origem sem informações privadas. Não deve haver Compra nem disparo cruzado de outro canal. O `contact_click` da página de contato continua exclusivo do WhatsApp entre esses dois canais.
3. Verifique se a medição automática de cliques de saída não registrou o endereço de WhatsApp ou o link de discagem. Confira consentimento negado e bloqueio da tag em ambiente de teste com tráfego externo bloqueado. Não faça chamadas ou cliques artificiais em produção.
