# Google Ads — proposta de conversões pelo servidor

Status: proposta técnica, consultada em 11/12/2026. Não implementa envio externo, migration, credenciais, alterações de ações do Google Ads nem publicação. Cada uma dessas etapas depende de autorização específica.

## Recomendação e compatibilidade

A opção preferida é **Data Manager API, conversões online com múltiplas fontes, usando a mesma ação Compra já existente**, condicionada à elegibilidade da conta. O recurso ainda está em beta, aceita ações de site configuradas manualmente e deduplica navegador/API dentro da mesma ação por ID da transação. Se a tag não tiver registrado a transação, os dados enviados podem originar uma conversão. Não há deduplicação entre ações diferentes. A ativação tem período inicial de 14 dias: conversões adicionais aparecem em relatórios, mas ainda não participam de lances; depois passam automaticamente a participar. Atualizações de valor ficam desativadas nesse período. [Requisitos e comportamento oficial](https://support.google.com/google-ads/answer/16542291).

Portanto, é tecnicamente possível recuperar um pagamento legítimo sem o comprador retornar à confirmação. Isso depende da habilitação do recurso, de identificadores de atribuição aceitos e do consentimento aplicável; não significa que todo pagamento será atribuído a um anúncio.

A API usa `productDestinationId`, correspondente ao ID da ação, e uma conta Google Ads proprietária. Não recebe o `send_to` do navegador como substituto desses campos. O código `7807098196`, informado pelo responsável no painel, deve ser conferido contra o ID efetivo da ação antes da integração. A ação deve continuar vinculada ao destino web `AW-18482833340/t-gCCNS624odELzPpu1E`. `eventTimestamp` preserva a data real da conversão e `transactionId` precisa coincidir com o navegador. Campos financeiros divergentes podem atualizar o valor da conversão já registrada após o período inicial. [Contrato de eventos online](https://developers.google.com/data-manager/api/devguides/events/google-ads/online/send-events).

| Alternativa | Avaliação para a Marjouxs |
| --- | --- |
| Data Manager online na ação atual | Preferida se a conta estiver habilitada; mantém uma única ação comercial e permite deduplicação oficial entre fontes. |
| Nova ação para importação offline via Data Manager | Alternativa a avaliar se o recurso online não estiver disponível. Requer autorização para a nova ação e revisão das metas. A ação antiga e a nova não devem medir a mesma venda como duas ações principais da mesma campanha. |
| Google Ads API `UploadClickConversions` | Não assumir disponibilidade para uma integração nova. Desde 15/06/2026 existem restrições ligadas ao histórico do projeto Cloud; a orientação atual para novas integrações offline é Data Manager. [Restrição oficial](https://developers.google.com/google-ads/api/docs/conversions/overview). |
| Google Tag Manager server-side | Exige infraestrutura, configuração de tags, autenticação, origem confiável do evento e monitoramento adicionais. Um contêiner sozinho não fornece uma fila confiável nem resolve a atribuição ou o consentimento. Não é a primeira opção proposta para a infraestrutura atual. |

Esta proposta não trata um envio genérico de enhanced conversions como substituto automático da compra. A recuperação descrita depende especificamente do mecanismo online com múltiplas fontes ou de uma arquitetura offline aprovada.

## Fluxo proposto

1. A confirmação atual da InfinitePay continua validando o pagamento no backend. Redirect, URL, clique em pagar e chamada da tag não confirmam pagamento.
2. Após a confirmação persistida, registrar um evento numa outbox específica do Ads, com snapshot financeiro e de consentimento. A indisponibilidade do Google não deve impedir nem desfazer o pagamento.
3. Um worker autenticado obtém um lote limitado, valida elegibilidade e envia somente eventos válidos ao destino autorizado.
4. Persistir o identificador da requisição e consultar os diagnósticos da API, distinguindo aceitação, processamento e eventual atribuição no Ads.

A criação durável do evento precisa evitar a lacuna entre confirmar o pagamento e enfileirar. Recomenda-se inserção transacional junto ao registro confiável de pagamento, ou reconciliador idempotente com marco de ativação e filtros estritos. A escolha envolve **migration e revisão do contrato do backend**, a serem propostas e autorizadas separadamente. Não reaproveitar a outbox do GA4 como se os destinos e estados fossem equivalentes.

## Dados e valor comercial

- `transactionId`: número estável do pedido, exatamente igual ao `transaction_id` do navegador e ao identificador comercial do GA4. Nunca gerar outro ID para uma retentativa.
- `eventTimestamp`: `paidAt` original, com fuso explícito. Não substituir pela hora do envio para contornar janelas do Google.
- Moeda: `BRL`.
- Valor: produtos efetivamente pagos após descontos, excluindo frete e impostos identificados separadamente. Converter centavos inteiros em reais apenas na serialização.
- Fonte: snapshot persistido e consistente do pedido. Não usar preço atual do catálogo, valores da URL ou valores informados pelo navegador. Não usar o recebimento líquido do gateway, que pode incorporar taxas.
- Desconto geral só deve reduzir produtos quando sua alocação for conhecida. Se não for possível reconciliar itens, desconto, frete e total, bloquear o evento para diagnóstico, sem inventar um valor.

O cálculo precisa ser compartilhado conceitualmente com a correção pendente do GA4 e testado com os mesmos exemplos. A publicação deve coordenar essas regras sem substituir arquivos daquela tarefa. Como dados do servidor podem corrigir o valor recebido pela tag, unidades, arredondamento e composição devem coincidir antes da ativação.

## Atribuição, consentimento e privacidade

A infraestrutura atual não garante uma associação persistida entre pedido e GCLID/GBRAID/WBRAID. A proposta requer captura first-party na visita, associação ao mesmo checkout/pedido e persistência controlada. Os parâmetros devem ser validados em tamanho e formato, tratados separadamente e usados conforme o contrato do método escolhido. Eles são dados de atribuição, nunca prova de pagamento. Não fabricar identificadores nem tentar decodificá-los para inferir identidade.

Persistir o estado e o instante do consentimento junto ao snapshot. Negação, revogação ou ausência de evidência exigem uma política explícita antes de qualquer envio; a proposta adota bloqueio conservador para envio externo enquanto a evidência estiver ausente. Uma compra posterior não autoriza retroativamente capturar identificadores sem permissão. Não converter silenciosamente ausência de consentimento em `GRANTED` nem depender de um padrão permissivo da conta.

Definir finalidade, transparência, prazo de retenção, controle de acesso e tratamento de revogação com o responsável de privacidade. A adequação à LGPD precisa ser validada para a operação real, sem presumir que esta proposta seja um parecer jurídico. Não adicionar coleta de CPF, endereço, IP, e-mail, telefone ou fingerprint como solução automática para falta de click ID. Hash de dado pessoal não elimina as obrigações de proteção. Enhanced conversions com dados pessoais seria um escopo separado.

Credenciais ficam exclusivamente no servidor, em variáveis protegidas, com acesso mínimo e rotação. Projeto Google Cloud, API habilitada, OAuth e permissões de conta devem ser configurados por pessoa autorizada. [Acesso à API](https://developers.google.com/data-manager/api/devguides/quickstart/set-up-access). Logs não devem conter tokens de pedido, credenciais, parâmetros de clique completos ou dados pessoais.

## Outbox, retentativas e idempotência

A proposta estrutural inclui:

- Chave única por conta proprietária, ação e pedido. Versão de payload é metadado, não parte da chave que permitiria duplicar a mesma compra numa atualização.
- Snapshot imutável do pagamento e dos dados autorizados; mudanças comerciais posteriores exigem tratamento próprio, não reenvio informal de compra.
- Estados explícitos: pendente, processando, aceito para processamento, processado sem erro conhecido, bloqueado, expirado e tentativas esgotadas. Aceitação da API não comprova atribuição nem aparição em relatórios.
- Claim atômico com lease e token de execução; somente o worker que possui o claim conclui a tentativa. Um lease vencido pode ser recuperado sem alterar `transactionId`.
- Número máximo de tentativas, prazo máximo e `next_attempt_at`. Proposta inicial: até oito tentativas de envio, com backoff e jitter; os intervalos finais dependem das cotas, SLA e janela aceita pelo método escolhido.
- Limite independente para consultas de diagnóstico, evitando que eventos aceitos sejam reenviados enquanto ainda estão sendo processados.
- Falhas transitórias de rede/servidor e limites por minuto podem ser repetidos. Cota diária deve suspender o processamento até sua renovação. Erros de autenticação/configuração pausam a integração; payload inválido, consentimento ausente e janela vencida ficam bloqueados, sem laço infinito. [Tratamento oficial de erros](https://developers.google.com/data-manager/api/devguides/concepts/understand-errors).

O prazo de expiração deve respeitar a menor janela aplicável ao método, ao identificador e à ação. Não copiar o limite temporal do GA4 para o Ads nem prometer uma janela universal sem confirmar a configuração. Enviar rapidamente é uma meta operacional; não usar essa meta para falsificar o horário original. Na ativação, um marco explícito de elegibilidade impede reenvio de pedidos históricos. Reprocessamento manual exige autorização, diagnóstico e reutilização do mesmo ID.

Uma resposta de ingestão bem-sucedida retorna um identificador que permite acompanhar processamento e erros por destino. Persistir essa referência; não marcar falhas ou simples chamadas HTTP como entrega comprovada. [Status e diagnósticos](https://developers.google.com/data-manager/api/devguides/diagnostics).

O caso inevitável de timeout depois de o Google receber a requisição é mitigado pela chave persistente e pelo mesmo `transactionId` na mesma ação. Nenhuma fila distribuída garante conhecimento instantâneo de recebimento remoto. A deduplicação do Ads é parte do contrato, não uma confirmação substituída por marca local.

## GA4, custos e limites

A compra GA4 pode continuar como medição analítica. Se for importada para o Ads, não deve concorrer como outra ação principal com a mesma compra direta. Compartilhar `transaction_id` não deduplica ações distintas. Conferir metas por campanha e configurações existentes antes de qualquer ativação; não alterá-las automaticamente.

Custos incrementais esperados: execuções e créditos da Netlify, armazenamento e operações da fila no Supabase, tráfego, consultas de diagnóstico e monitoramento. GTM server-side acrescentaria hospedagem e operação próprias. Estimar com volume de pedidos e frequência real antes de aprovar; não prometer custo zero. A API impõe cotas por projeto, exige limitação de concorrência e monitoração. [Cotas oficiais](https://developers.google.com/data-manager/api/devguides/limits).

Riscos restantes: recurso beta indisponível, consentimento ou atribuição ausentes, bloqueios e permissões da conta, inconsistência de valores durante integração das tarefas, filas atrasadas, mudanças do fornecedor e ausência de acesso autenticado aos diagnósticos. O servidor reduz dependência do retorno do comprador, mas não garante atribuição de todas as vendas.

## Implementação futura, publicação e rollback

1. Confirmar no painel elegibilidade, origem manual da ação, ID efetivo, conta proprietária e metas. Obter autorização específica para arquitetura, credenciais, persistência de atribuição e migration.
2. Apresentar schema, política de consentimento/retenção, orçamento e plano de operação. Revisar integração com as melhorias de GA4 e Merchant preservadas, sem misturar mudanças comerciais.
3. Implementar isoladamente com clientes HTTP simulados. Cobrir pagamento pendente/confirmado/tardio, navegador fechado, repetição, concorrência, crash após envio, consentimento negado, erros parciais, expiração, descontos e frete. Nenhum teste deve enviar conversões fictícias à conta de produção.
4. Publicar apenas após autorização, com envio externo desativado e marco de ativação explícito. Validar fila e payload localmente antes de habilitar o worker. Não executar backfill de pedidos antigos.
5. Acompanhar uma compra legítima autorizada ou naturalmente realizada, comparando pedido, payload, diagnósticos e relatório. Se houver retorno do comprador, usar Tag Assistant e confirmar um único ID comercial nos dois caminhos. Registrar que callback da tag e HTTP 200 da API não comprovam atribuição.
6. Monitorar o período inicial e revisar os resultados antes de seu término, quando as conversões adicionais poderão participar automaticamente dos lances. Qualquer mudança de meta ou ação requer aprovação explícita.

Rollback: desativar o worker/envio externo por configuração; preservar pagamentos, snapshots e diagnósticos. Não apagar eventos, reiniciar contadores ou mudar IDs. Reverter somente a integração aprovada, mantendo compatibilidade com a estrutura persistida; não remover colunas/tabelas às pressas. Qualquer alteração necessária da ação/metas no Google Ads é uma operação separada e autorizada. A retomada respeita expiração, consentimento e idempotência, sem replay automático do histórico.

**Pendência para iniciar esta arquitetura:** autorização específica e confirmação de elegibilidade/acesso da conta. A Fase 2 local do navegador pode ser revisada independentemente; esta proposta não habilita qualquer envio pelo servidor.
