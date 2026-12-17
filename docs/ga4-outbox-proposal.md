# Proposta separada: tentativas e quarentena da outbox GA4

**Não implementada. Não é uma migration. Requer autorização específica e auditoria do schema/RPCs atuais antes de qualquer mudança.** A correção GA4 local preserva os eventos não enviados como falhas diagnosticáveis e não altera banco ou produção.

## Problema existente

A função agendada roda a cada cinco minutos, com lote de cinco eventos. O contrato SQL versionado seleciona `pending`/`failed` após `next_attempt_at`, incrementa tentativas e recupera locks antigos; não há teto de tentativas. O backoff documentado cresce de 30 segundos até uma hora. IDs ausentes, recusa de consentimento, snapshots incoerentes e compras fora da janela não se resolvem por repetição automática.

Mesmo sem chamada ao Google, cada repetição utiliza claim/fail, leitura do pedido e execução do worker. Grande volume de falhas permanentes compete com eventos novos e notificações. Não estimamos custo monetário sem métricas de volume e planos. Em indisponibilidade prolongada da Netlify, eventos podem ultrapassar a janela GA4; jamais devem receber data nova para serem aceitos.

## Classificação proposta

| Situação | Tratamento futuro recomendado |
| --- | --- |
| Rede, timeout, HTTP 429/5xx | Retry limitado, backoff exponencial com jitter; manter identidade e data. |
| Configuração/credencial inválida, HTTP 4xx permanente | Bloqueio operacional até correção comprovada; não repetir a cada hora sem limite. |
| `client_id` ausente/inválido ou consentimento negado | Quarentena sem envio; não inventar ID nem buscar outro cliente/pedido. Ausência de ID não permite inferir consentimento. |
| Sessão inválida preenchida | Quarentena para diagnóstico; não substituir por sessão aleatória. |
| Snapshot financeiro inconsistente/desconto sem alocação | Quarentena sem alterar o pedido; correção exige evidência comercial e contrato explícito. |
| Pedido pago não encontrado | Distinguir indisponibilidade de consulta de estado comercial após auditoria; não presumir que todo erro é temporário. |
| Pagamento com mais de 72 horas | Estado terminal `expired`, sem envio e sem alterar `paid_at`. |
| Data futura | Bloqueio e diagnóstico de relógio/dado; não reenviar com data da tentativa. |
| Tentativas esgotadas | Estado `exhausted` ou equivalente, retido e visível; nunca `sent`. |
| 2xx do MP | Transporte aceito; não significa ingestão validada. Manter distinção operacional nos relatórios. |

Hoje transporte é registrado como `ga4_delivery_failed`; o código não distingue status HTTP para política de retry. Essa separação deve ser implementada junto com a política futura, sem guardar URL, segredo ou corpo do provedor.

## Desenho mínimo proposto

1. Acrescentar estados de quarentena/expiração/esgotamento ou campos equivalentes, sem reutilizar `sent`/`processed_at` para eventos não enviados. Registrar categoria de falha, primeira tentativa e motivo sanitizado.
2. Ampliar as RPCs atomicamente, com parâmetros opcionais compatíveis com consumidores existentes. Manter `UNIQUE(order_id, event_type)`, lock token, locks expirados e `FOR UPDATE SKIP LOCKED`.
3. Claim deve excluir eventos terminais e respeitar teto por tipo. Proposta inicial para GA4: até oito tentativas de transporte e nunca além da janela válida do pagamento. O número precisa de aprovação operacional; não foi aplicado. Não mudar políticas de e-mail ou ERP como efeito colateral.
4. Falhas permanentes não devem retornar automaticamente ao claim. Retry manual deve exigir motivo, revisão de idade e validade dos identificadores originais. Não reabrir eventos já concluídos, não trocar transaction_id e não enviar lote histórico indiscriminado.
5. Preservar os registros para diagnóstico com acesso restrito e política de retenção existente. Dashboard/alerta deve mostrar quantidade, idade e motivo, sem expor dados pessoais ou API secrets.
6. Se for necessário consentimento completo, desenhar CMP e snapshot mínimo de decisão/instante/versão, além de revogação e retomada de pedidos. IDs existentes não provam consentimento atual. Isso é projeto separado e não pode ser inferido pela outbox.

## Riscos e validação da proposta

- Novos estados podem afetar consultas administrativas e consumidores; auditar antes de migration.
- Um teto baixo pode reduzir medições durante falhas prolongadas; monitorar e ajustar com autorização, sem violar a janela de data.
- Classificação incorreta pode bloquear eventos recuperáveis. Manter evidências, reprocessamento restrito e rollback compatível sem liberar eventos históricos em massa.
- Nenhum desenho elimina totalmente a ambiguidade de timeout após recebimento pelo Google; manter transaction_id estável e não prometer exatamente uma transmissão.
- Testar concorrência, lock expirado, perda de ack, temporário→sucesso, permanente→quarentena, limite de tentativas, idade de 72h, consentimento, ausência de PII e convivência com `order.paid`/ERP em banco isolado.

Plano: autorizar desenho → revisar schema atual em leitura → preparar migration e rollback separados → validar em ambiente isolado → revisar diff/consumidores → autorizar aplicação/publicação. Nada dessa sequência foi executado em produção nesta tarefa.
