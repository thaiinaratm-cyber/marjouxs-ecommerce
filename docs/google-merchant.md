# Google Merchant Center — catálogo administrado

Validação: 11/11/2026. Base de publicação: b37690c797c21591b8bc5e3d7fb7bea19469cdb0. Implementação local; nenhum commit, push ou deploy realizado.

## Revisão final da retomada — 23/11/2026

O código dos dez arquivos de implementação/testes permanece idêntico ao da cópia isolada aprovada; apenas esta documentação foi consolidada. Os logs finais já incluíam 401 testes aprovados/4 desativados na base isolada e 1.219 aprovados/6 desativados no workspace. Não foi repetida a suíte nesta retomada. Revisão de segurança sem bloqueio concreto; git diff --check aprovado, com conferência dos cinco arquivos novos sem problemas de whitespace.

A produção mudou por outras tarefas: GitHub main e Netlify apontam agora para b3c3502ec765a96b443f3198e8a5be433e356c7d, deploy 6afdd0d5eea3f499a1151e48 ready. São 19 commits posteriores à base validada. Entre os arquivos deste escopo, lib/catalog/index.ts mudou na produção (cache v4 e recomendações); também mudaram contratos do catálogo e dependências. Antes de publicar, integrar somente os hunks Merchant sobre o HEAD remoto atual, preservando as novas funções, e executar a validação dessa composição. Não substituir o arquivo atual por sua cópia antiga.

Nesta data, home e /google-merchant.xml retornaram HTTP 503, Server Netlify, com error=usage_exceeded. Esse bloqueio externo impede confirmar atualmente o XML público ou uma nova contagem em produção. Os números, comparações HTTP e amostras abaixo são evidências de 11/11/2026, não uma afirmação de funcionamento público em 23/11. A indisponibilidade precisa ser tratada na hospedagem e revalidada antes de publicação; nenhuma configuração da Netlify foi alterada.

Novas edições de documentação/SQL de outras tarefas apareceram desde o snapshot de 11/11 e foram preservadas. Não foram incorporadas à correção Merchant nem revertidas.

## Causa raiz e arquitetura

O feed chamava getVisibleProducts() sem argumento e lia data/products.ts. Vitrine, sugestões e sitemap já consultavam lib/catalog/Supabase. A migração do catálogo deixou o feed com preços antigos e sem os novos produtos. Limpar cache HTTP não corrigiria essa diferença de fontes.

O endpoint agora usa getPublicProducts({ fresh: true }): mesmo leitor, normalização, paginação e regras públicas do catálogo administrado. PRODUCT_CATALOG_SOURCE=database é obrigatório; ausência/configuração estática retorna 503. Não se juntam registros estáticos ao resultado nem se recuperam produtos removidos do arquivo antigo.

data/products.ts ainda participa da compatibilidade de identidade/ordenação na camada pública; não fornece preço nem disponibilidade ao feed em modo database. Checkout possui configuração separada CHECKOUT_CATALOG_SOURCE, preservada. A validação pública de quatro produtos confirmou os preços administrados também nesse fluxo.

## Cache, desempenho e falhas

- Leitor coletivo existente, paginado em blocos de 500, para produtos ativos, imagens e taxonomias. Sem consulta por produto.
- O caminho padrão das páginas conserva cache de 300 segundos, tag marjouxs-public-catalog e invalidação administrativa. A deduplicação React padrão foi preservada.
- Apenas o feed lê dados atuais com fetch no-store, evitando snapshot stale-while-revalidate após falha. Atualizações do banco refletem na próxima leitura bem-sucedida, sem editar data/products.ts ou fazer build.
- XML com Cache-Control no-store. A frequência de importação da conta Google é independente.
- Erro da fonte, normalização inválida, configuração inadequada, identidade duplicada, falha transitória de imagem ou catálogo elegível vazio: 503 genérico, Retry-After 300. Nunca XML vazio 200 ou detalhes internos.
- A paginação existente não é uma transação única entre tabelas. Edições administrativas concorrentes podem exigir nova tentativa. Não foram criadas tabelas, RPCs ou escritas.
- Medição inicial neste ambiente: aproximadamente 4,2 s na primeira geração e 2,1 s posteriormente. Não representa SLA da Netlify; medir novamente após publicação e crescimento do Storage.

## Elegibilidade e disponibilidade

Exigem-se produto público, categoria física suportada, ID/slug válidos, preço positivo em centavos, título, descrição cadastrada e imagem principal autorizada/acessível. O sitemap não determina elegibilidade Merchant.

| Situação | Resultado |
| --- | --- |
| Disponível | in_stock |
| Sob encomenda comprável | in_stock |
| Indisponível temporariamente, ainda público e com demais campos válidos | out_of_stock, preservando ID |
| Oculto/removido | Ausente da fonte e do feed |
| Serviço, sem preço/descrição/imagem principal válida | Excluído |

O responsável confirmou que todas as peças sob encomenda vendidas pelo checkout podem ser produzidas e despachadas em 3 a 5 dias úteis. in_stock expressa capacidade de aceitar/atender o pedido nesse prazo; não declara quantidade física. Mantém coerência com o JSON-LD. Não se inventam estoque, availability_date, preorder, backorder ou prazo de transporte.

getMerchantCatalog retorna motivos de exclusão para auditoria: category, availability, price, identity, image, title e description. Esses diagnósticos não entram no XML. Imagem principal definitivamente inacessível exclui o produto; adicional inacessível é removida sem substituir a principal.

## Preços, promoções e IDs

Preço padrão: product.price em BRL. Se oldPrice for válido e maior, price=oldPrice e sale_price=product.price. O preço efetivo coincide com página, JSON-LD e valor unitário do checkout. Percentuais isolados não geram preço anterior ou promoção. Não são inventadas datas de promoção.

Pix e parcelas não são aplicados ao preço padrão do feed. A unidade comercial é preservada, inclusive o par de alianças. Diferenças entre mensagens Pix da produção e alterações locais de outra tarefa foram preservadas; não houve modificação do pagamento ou de seus textos nesta correção.

Identidade permanece legacy_id ?? id e usa o algoritmo getGoogleProductId já publicado, inclusive hashes de IDs longos. Não depende de nome, preço ou slug. Novos produtos conservam UUID público. IDs duplicados, inclusive por diferença de caixa, e URLs duplicadas interrompem o XML.

Mantidos brand=Marjouxs Joias, condition=new e identifier_exists=false. A ausência de GTIN/EAN/MPN foi confirmada anteriormente pelo responsável. Não foram inventados identificadores, avaliações ou políticas.

## Imagens e segurança

- Locais: somente /produtos/, presentes e não vazias no inventário de build existente. Alterações físicas continuam exigindo deploy.
- Storage: exclusivamente a origem HTTPS de NEXT_PUBLIC_SUPABASE_URL e o bucket público ecommerce-product-images.
- Rejeitados URLs assinadas, query/hash, userinfo, porta não padrão, origens arbitrárias, traversal, backslash, codificações ambíguas e placeholders. URL canônica limitada a 2.000 caracteres.
- Formatos suportados já usados pelo catálogo: JPEG, PNG, WebP e GIF. AVIF e SVG não são exportados. Nenhuma imagem foi convertida ou modificada.
- HEAD Storage anônimo, sem redirects, timeout de quatro segundos; valida status, MIME compatível com extensão e Content-Length positivo até 16 MiB quando informado.
- Deduplicação por URL e no máximo seis verificações simultâneas. Cache por até 300 segundos, com idade conferida explicitamente; resultado stale exige nova verificação. URL nova gera cache miss.
- 403/404/410, redirect, tipo/tamanho inválido: ausência definitiva. Rede, timeout, 408/429/5xx: lote interrompido e 503, sem exclusão silenciosa por falha transitória.
- Assets locais não causam requisições HTTP circulares por geração. Todos os assets efetivamente exportados foram conferidos por HEAD na validação de publicação.
- Campos XML selecionados explicitamente; não são serializados objetos brutos, technicalNotes, service role, clientes, pedidos ou dados financeiros internos. Limpeza de HTML, caracteres XML inválidos e escape preservados. Links canônicos HTTPS de produção.

Verificação de acesso/MIME não certifica bytes, resolução, enquadramento ou aprovação visual pelo Google. Essas condições continuam sujeitas aos diagnósticos Merchant; não se alteraram imagens para eliminar avisos.

## Quantidades e exclusões atuais

| Medida | Quantidade |
| --- | ---: |
| Produtos públicos administrados | 544 |
| Feed antigo ainda em produção | 386 |
| Feed corrigido local | 388 |
| IDs anteriores preservados | 386 |
| Novos elegíveis | 2 |
| Produtos anteriores removidos | 0 |
| Descrição cadastrada vazia | 155 |
| Preço ausente/inválido | 1 |
| Promoções válidas | 7 |
| Imagens únicas exportadas | 387 |

Os 157 candidatos da auditoria anterior foram identificados por JSON-LD. A fonte atual mostrou que 155 possuem description vazio e o SEO gera a descrição exibida no schema. Não foram inventadas descrições para incluí-los. Exemplo também confirmado na API pública: anel-ametista-majeste, preço 7840 e description.length=0. alianca-prata-950-chanfrado-2 permanece excluído por preço.

Novos itens (nomes originais preservados):

- Aliança Quadrada C/ Frezo: alianca-quadrada-c-frezo; ID 1c48e300-27f7-48bb-82fc-2d901cf2b686; R$ 8.100,00.
- pulseira cartier oca 4mm 5mmbonita: pulseira-cartier-oca-4mm-5mmbonita; ID bec142f5-9f8a-4804-9172-1e00a9e20360; R$ 6.000,00.

A lista completa de 156 exclusões, com ID, slug, nome e motivo, acompanha os artefatos da entrega em produtos-excluidos.csv.

| Amostra | Feed antigo | Fonte/API/página/JSON-LD/checkout/feed corrigido |
| --- | ---: | ---: |
| Anel Ouro 18k com Pérola | R$ 990,00 | R$ 3.600,00 |
| Aliança Ouro 18k Redonda com Trancas | R$ 18.900,00 | R$ 24.900,00 |
| Aliança Quadrada C/ Frezo | Ausente | R$ 8.100,00 |
| pulseira cartier oca 4mm 5mmbonita | Ausente | R$ 6.000,00 |

A aliança com tranças usa preço anterior R$ 29.900 e sale_price=24900.00 BRL. O nome antigo da imagem contém 18900, mas não determina o preço nem foi renomeado.

## Arquivos do escopo

1. app/google-merchant.xml/route.ts
2. app/google-merchant.xml/route.test.ts
3. lib/catalog/index.ts
4. lib/catalog/merchant-source.test.ts
5. lib/google-merchant.ts
6. lib/google-merchant.test.ts
7. lib/google-merchant-images.ts
8. lib/google-merchant-images.test.ts
9. lib/google-merchant-image-access.ts
10. lib/google-merchant-image-access.test.ts
11. docs/google-merchant.md

## Validação e preservação

GitHub/Netlify permaneceram em b37690c, deploy 6ad26fec6eeadb743e34ebb0 ready. Workspace main em f637997 contém outras tarefas. Somente os arquivos acima foram alterados/criados; foram copiados para a base isolada com seu lockfile Next 14.2.35. Não se incorporaram Next 15, checkout, InfinitePay, deduplicação, Ads, GA4 ou exclusões de imagem locais.

O snapshot inicial registra SHA-256 de 811 caminhos existentes. A conferência em 11/11 mostrou somente seis arquivos existentes e cinco novos deste escopo. A retomada de 23/11 preserva também as alterações posteriores de outras tarefas. A exclusão local de public/produtos/anel-teste-01.jpg continua fora do escopo; a imagem permanece na base isolada publicada.

- Suíte completa isolada: 401 aprovados e 4 desativados. Suíte completa do workspace: 1.219 aprovados e 6 desativados. Os 119 testes direcionados de Merchant estão incluídos; gateway/checkout usam simulações, sem compras.
- Lint sem erros/avisos; TypeScript aprovado; build de produção aprovado; git diff --check aprovado na configuração normal, incluindo conferência dos arquivos novos.
- GET/HEAD do feed corrigido: 200, application/xml; charset=utf-8, no-store; HEAD sem corpo. POST 405.
- XML real parseado por XmlReader/.NET com DTD proibido e resolução externa desativada.
- 388 itens comparados com fonte, páginas e JSON-LD: HTTP 200, preço, ID, canonical e disponibilidade coincidentes.
- 387 imagens únicas: HEAD 200 e MIME de imagem, sem falhas.
- Quatro amostras conferidas na API pública e no endpoint /api/cart/validate, que apenas consulta e valida preços/linhas. Nenhum pedido, cobrança ou pagamento criado.
- Home, categoria, produtos, carrinho, checkout, confirmação, sitemap e robots: HTTP 200 localmente. Não é certificação ponta a ponta de pagamentos/conversões.
- As primeiras três falhas de testes decorreram da extração TAR no Windows alterar os nomes acentuados de dois banners. Foram repostos somente os blobs na cópia isolada; nenhuma mudança no código/testes/banners de outras tarefas.
- Avisos existentes de Browserslist e serialização webpack não impedem build. Dependências não foram alteradas para eliminá-los.

## Pendências e publicação controlada

1. Aguardar autorização explícita para commit/push/deploy.
2. Preparar publicação sobre o HEAD remoto atual, verificando mudanças desde b37690c. Revisar somente os 11 arquivos; não publicar o HEAD local e outras tarefas em conjunto.
3. Preservar PRODUCT_CATALOG_SOURCE=database e configuração pública Supabase já usada pela vitrine. Não versionar credenciais.
4. Recalcular dados se o catálogo mudar. As contagens são evidência de um instante, não limite fixo do código.
5. Após deploy autorizado, validar novamente XML, métodos HTTP, valores, imagens, IDs, rotas públicas e diagnósticos/importação Merchant.
6. Cadastrar descrições reais dos 155 produtos e preço do produto sem oferta em tarefa comercial autorizada. O feed os reavaliará automaticamente, sem mudança de código.
7. Conferir preparação de 3 a 5 dias úteis, transporte, frete e políticas na conta Merchant. Não presumir sincronização automática do Melhor Envio ou aprovação automática do Google.

## Referências oficiais

- Disponibilidade: https://support.google.com/merchants/answer/6324448?hl=en
- Data de disponibilidade: https://support.google.com/merchants/answer/6324470?hl=en
- Preço: https://support.google.com/merchants/answer/6324371?hl=en
- Preço promocional: https://support.google.com/merchants/answer/6324471?hl=pt
- Imagens: https://support.google.com/merchants/answer/6324350?hl=en
- IDs estáveis: https://support.google.com/merchants/answer/6324405?hl=en
- Identifier exists: https://support.google.com/merchants/answer/6324478?hl=en
