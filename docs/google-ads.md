# Google Ads — conversão Compra, Fase 2

Esta implementação melhora a recuperação no navegador. Não cria envio pelo servidor, migração, alteração de pedidos, cobrança ou configuração no Google Ads. A arquitetura independente do retorno do comprador está descrita em [proposta separada](google-ads-server-proposal.md) e depende de autorização específica.

## Tag e fonte do pagamento

A Google Tag continua no único componente global `components/google-analytics.tsx`, incluído em `app/layout.tsx`. O carregamento compartilhado de `gtag.js` e a configuração do GA4 não foram alterados nesta fase.

- Google Ads: `AW-18482833340`.
- Destino Compra: `AW-18482833340/t-gCCNS624odELzPpu1E`.
- Moeda: `BRL`.

`OrderConfirmation` recebe o pedido pela resposta atual e válida de `GET /api/orders/{token}`, sem cache. A página de acompanhamento recebe um snapshot público consultado pelo servidor no fluxo existente, após autenticação de acompanhamento. Ambas entregam esse snapshot a `trackGoogleAdsPurchaseWhenReady`.

`getGoogleAdsPurchase` exige `paymentStatus === "paid"`, `paidAt` válido, número de pedido no formato esperado e snapshot financeiro reconciliável. A elegibilidade temporal é conferida antes da observação. Redirect, abertura da página, clique em pagar ou parâmetros da URL não comprovam pagamento.

A confirmação continua pertencendo ao backend existente: validação oficial da InfinitePay, conferência dos valores e persistência da confirmação. Nenhuma transição financeira foi adicionada ao navegador. `transaction_id` é o `orderNumber` persistido, estável entre páginas e tentativas. Não é criado um identificador novo a cada envio.

## Valor comercial

`lib/purchase-value.ts` calcula o faturamento dos produtos a partir dos itens do pedido já precificados pelo servidor. O cálculo usa centavos inteiros e exige:

- `unitPriceCents × quantity === subtotalCents` de cada item;
- soma dos itens igual ao subtotal do pedido;
- `subtotalCents + shippingCents - discountCents === totalCents`;
- quantidades, totais e demais centavos válidos, sem exceder inteiros seguros.

O `value` é a soma dos produtos dividida por 100, excluindo frete. Produtos de R$ 900,00 mais R$ 30,00 de frete resultam em `value: 900`, com `currency: "BRL"`. Promoções já incorporadas ao preço unitário persistido permanecem refletidas no valor. Não se usa preço atual do catálogo, total do carrinho, valor da URL nem recebimento líquido do gateway.

O modelo atual não informa a alocação de um desconto adicional entre produtos e frete. Por isso, `discountCents` diferente de zero bloqueia o evento com o resultado `purchase_discount_unresolved`, em vez de inventar uma distribuição. Snapshot inválido retorna `purchase_snapshot_invalid`. Esses resultados são códigos do helper; esta fase não cria uma fila persistente de diagnósticos. Nenhum imposto é inferido ou subtraído sem campo confiável.

A regra corresponde à abordagem conservadora da correção pendente do GA4, que continua em sua cópia isolada. Não significa que o GA4 publicado já esteja corrigido. A integração futura deve comparar os dois cálculos com os mesmos pedidos antes da publicação.

## Pagamentos tardios e retorno ao pedido

`lib/checkout/confirmation-polling.ts` mantém a consulta rápida nos primeiros 120 segundos. Depois, consulta a cada 30 segundos até o limite absoluto de 15 minutos. O aviso de espera pode aparecer após os 120 segundos enquanto as consultas continuam. A consulta é somente de leitura e usa o endpoint existente.

Quando a página fica oculta ou o navegador fica offline, a consulta é suspensa e a requisição ativa é cancelada. Retorno ao foco, visibilidade ou rede pode provocar nova consulta, respeitando o limite absoluto e sem requisições simultâneas. Pagamento confirmado, falha, análise, pedido inexistente ou desmontagem encerram o observador conforme o estado retornado. Um estado de análise que posteriormente se torne pago exige nova consulta por revisita.

`GoogleAdsOrderRecovery` permite recuperar uma compra elegível ao retornar à página de acompanhamento. Essa página usa o snapshot novo do servidor, mas não ganhou polling próprio: se estiver aberta com pedido pendente, é necessário atualizar ou revisitar para obter a confirmação posterior.

Fechar o navegador encerra a execução. Uma revisita pode recuperar a medição dentro dos limites abaixo; sem retorno do comprador não há envio pelo navegador. Pagamentos após 15 minutos dependem de nova consulta/revisita. Não há promessa de cobertura integral sem a arquitetura pelo servidor.

## Ativação e proteção do histórico

`NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_V2_START_AT` deve conter o instante de ativação autorizado em ISO 8601 com fuso explícito. **Vazio, inválido ou sem fuso desativa a compra V2.** A data deve ser definida apenas na publicação autorizada, sem retroagir para recuperar pedidos antigos.

O pedido precisa ter sido criado a partir desse marco; `paidAt` deve ser igual ou posterior à criação, não estar no futuro e ter menos de 24 horas no relógio do navegador. Pedidos criados antes da ativação, inclusive os ainda pendentes naquele instante, ficam excluídos. Uma nova publicação não deve avançar ou retroagir o marco sem avaliar essa consequência.

`NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_ENABLED=false` desativa as compras V2. As duas variáveis são públicas e incorporadas ao bundle: alterações exigem novo build/publicação. Essa chave não é um desligamento remoto de abas ou bundles antigos já carregados. A tag global e o GA4 permanecem independentes.

As marcas legadas de compra já processada são respeitadas, evitando reenviar pedidos por simples troca da implementação. Não limpar marcas nem reiniciar contadores como procedimento de recuperação.

## Tentativas, concorrência e deduplicação

`lib/google-ads-delivery.ts` observa uma compra por até 15 minutos por montagem, limitada também às 24 horas após o pagamento. Aguarda carregamento da tag, rede e página visível. No máximo três tentativas são registradas por destino e pedido, com intervalos mínimos de 30 segundos e depois 5 minutos entre chamadas. Revisitas respeitam os contadores persistidos quando o armazenamento está disponível.

A tentativa é registrada **antes** de chamar `gtag`. Uma chamada que retorna sem erro não vira uma marca de entrega. Os estados locais são `attempted`, `callback_observed` e `exhausted`. O callback da tag encerra as tentativas automáticas daquele registro, mas significa apenas evidência de processamento pelo mecanismo da tag: **não comprova recebimento, atribuição ou registro no Google Ads**. O timeout configurado na tag também limita o alcance dessa evidência. Uma chamada sem callback ou que lança erro pode ser repetida dentro do orçamento. Tentativas esgotadas não são classificadas como entregues.

Web Locks coordena abas por destino e pedido. Se estiver indisponível, rejeitar a solicitação ou demorar mais de um segundo, uma transação de leitura e escrita no IndexedDB faz uma reserva de dois segundos para a origem. Ela guarda apenas o horário de expiração. Duas abas que precisem dessa alternativa simultaneamente disputam a mesma reserva. A aba que perdeu a disputa pode tentar de novo após cinco segundos, respeitando o estado já registrado. A espera pela transação também é limitada a um segundo. Uma transação atrasada ou um callback de lock abandonado não autoriza um envio posterior.

Se o IndexedDB também estiver indisponível, a última alternativa entre abas usa uma reserva de curta duração no `localStorage`. Essa operação não é atômica. A verificação final de elegibilidade e do registro ocorre antes de cada envio. Eventos de gravação de reservas não acordam os demais observadores. O número do pedido aparece na chave local, junto com o destino. O registro contém estado, contadores e horários, sem valor da compra, token ou cadastro do comprador. A expiração lógica não apaga automaticamente as chaves persistidas.

Se falhar a gravação do callback, a evidência mantida na memória da página prevalece sobre um registro antigo. Sem armazenamento compartilhado, a proteção local não cobre abas e recarregamentos de forma confiável. Em situações de falha combinada, perfis diferentes ou troca do mecanismo de coordenação, ainda pode haver chamadas concorrentes. A mesma ação e o mesmo `transaction_id` permitem a deduplicação final pelo Google Ads.

## Consentimento, atribuição e privacidade

`lib/google-ads-consent.ts` observa os comandos públicos de Consent Mode na `dataLayer`; não lê internals do Google nem emite consentimento. Negação explícita de `ad_storage` ou `ad_user_data` bloqueia novas tentativas. Dados de consentimento malformados também bloqueiam. Uma concessão regional não sobrepõe uma negação quando a região do visitante não é conhecida. Atualização global válida pode liberar a observação dentro do prazo.

Ausência de comandos de consentimento **não é tratada como prova de consentimento afirmativo**: a implementação mantém a política própria da Google Tag. Não foi criada uma CMP nem corrigida a política de consentimento global. Uma futura CMP deve publicar seus comandos antes dos eventos de medição; a política e a evidência de consentimento continuam pendentes de revisão para a operação real. Revogação impede novas tentativas observadas, mas não desfaz chamadas já realizadas.

O contexto sanitizado continua preservando `gclid`, `gbraid`, `wbraid`, `gclsrc`, `_gl` e UTM, removendo outros parâmetros e fragmentos, inclusive tokens privados. A URL real não é alterada. A atribuição depende dos mecanismos nativos da tag, do navegador, do consentimento e de bloqueadores. Não foi criada persistência própria de click IDs nem alterado o redirect da InfinitePay.

Nenhum token, CPF, e-mail, endereço, gravação, credencial ou `new_customer` é incluído no payload. Não há novo `purchase` do GA4 pelo navegador. Se a compra GA4 for importada para o Ads, revisar metas para evitar duas ações principais contando a mesma venda: `transaction_id` não deduplica ações diferentes.

## Validação, publicação e rollback

Os testes locais devem usar pedidos sintéticos e uma função `gtag` simulada, bloqueando rede externa no navegador isolado. Cobrir os cenários de pagamento, valor, consentimento, armazenamento, locks, concorrência, carregamento tardio, revisita e expiração. Executar suíte completa, lint, TypeScript, build e verificação de whitespace. Emulação desktop/mobile não substitui teste final nos navegadores reais dos clientes.

Antes da publicação autorizada:

1. Integrar apenas o diff da Fase 2 numa base atual revisada, preservando as tarefas de GA4 e Merchant. Reconciliar alterações que compartilhem arquivos e repetir os testes afetados.
2. Conferir que o endpoint continua retornando o snapshot confiável, que a ação de site mantém o destino correto e que nenhuma ação GA4 adicional conta a mesma venda como principal.
3. Definir o marco de ativação no build, confirmar a política de consentimento e revisar a limitação de descontos adicionais. Não fazer backfill de pedidos anteriores.
4. Publicar somente após autorização, preservar o artefato anterior e validar site, produtos, carrinho, checkout, feed, sitemap e robots sem gerar compra fictícia.

Rollback preferido: desativar compras V2 por flag e rebuild autorizado, preservando tag global, pagamentos e registros. Restaurar um bundle anterior reativa também o comportamento e a regra de valor anteriores, por isso exige avaliação explícita. Não apagar histórico ou marcas para facilitar o rollback.

Na validação real, conectar Tag Assistant e acompanhar uma compra legítima autorizada ou naturalmente realizada. Confirmar ausência de conversão enquanto pendente; após confirmação do backend, conferir destino, moeda, valor líquido dos produtos e número real do pedido. Revisitar/F5 não deve provocar uma nova compra contabilizada. Comparar o pedido com o evento, diagnósticos e relatório do Ads, considerando o tempo de processamento e a elegibilidade de atribuição. Detectar a tag global ou observar o callback isoladamente não valida a conversão. Nunca disparar manualmente um evento fictício para remover o aviso “Configuração incorreta”.

Referências: [parâmetros e callback da Google Tag](https://developers.google.com/tag-platform/gtagjs/reference/parameters), [deduplicação por transaction_id](https://support.google.com/google-ads/answer/6386790?hl=en), [conversões GA4 no Ads](https://support.google.com/google-ads/answer/10632359?hl=en-EN), [proposta pelo servidor](google-ads-server-proposal.md).
