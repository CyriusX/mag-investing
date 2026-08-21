# Blueprint — Módulo de Mercado B3 para a MAG

## 1. Objetivo

Adicionar ao backend financeiro da MAG um módulo de mercado capaz de ingerir dados públicos oficiais da B3, normalizá-los e disponibilizá-los por API e MCP.

O primeiro incremento cobre preços históricos não ajustados de instrumentos negociados na B3. O desenho deve permitir adicionar posteriormente cadastro diário de instrumentos, índices e integrações B2B autenticadas sem acoplar o domínio à B3.

## 2. Decisões de escopo

### Incluído no MVP

- ingestão assíncrona da série histórica COTAHIST;
- preservação do arquivo bruto e de sua procedência;
- catálogo mínimo de ativos e instrumentos;
- preços históricos diários;
- resolução de ticker, nome e aliases;
- consulta de histórico e desempenho de preço;
- comparação de instrumentos;
- tools MCP integradas ao servidor existente;
- backfill, sincronização, auditoria, observabilidade e idempotência.

### Fora do MVP

- cotações em tempo real ou intraday;
- retorno total ajustado por dividendos e outros proventos;
- cálculo automático de índices;
- posição, movimentação ou carteira de investidores;
- OAuth 2.0, mTLS e APIs B2B da B3;
- indicadores econômicos do BACEN;
- novos dados da CVM;
- recomendação de compra ou venda.

`get_market_index` será implementada somente depois da validação do dataset oficial de índices. `get_economic_indicator` pertence ao futuro adapter BACEN. Dados empresariais e regulatórios continuam sendo atendidos pelo contexto `regulatory`.

## 3. Arquitetura aderente ao projeto atual

Não será criado um serviço independente nesta fase. O projeto permanece um monólito modular em TypeScript, com API e worker executados em processos separados.

```text
MAG
  |
  v
MCP existente
  |
  v
Market Context
  |-- public
  |-- application
  |-- domain
  `-- integrations/b3
          |
          v
      PostgreSQL

Worker existente
  |
  v
BullMQ / Redis
  |
  v
B3 public source -> raw storage -> parser -> normalizer -> PostgreSQL
```

O MCP é apenas uma interface para a IA. Regras de resolução, cálculo, cobertura e warnings ficam em casos de uso do contexto `market`.

## 4. Organização proposta

```text
src/
|-- apps/
|   |-- api/
|   |-- mcp/
|   `-- worker/
|
|-- contexts/
|   |-- market/
|   |   |-- domain/
|   |   |   |-- asset.ts
|   |   |   |-- instrument.ts
|   |   |   |-- price-observation.ts
|   |   |   `-- repositories.ts
|   |   |-- application/
|   |   |   |-- ingest-market-artifact.ts
|   |   |   |-- resolve-financial-entity.ts
|   |   |   |-- get-instrument.ts
|   |   |   |-- get-price-history.ts
|   |   |   |-- get-price-performance.ts
|   |   |   `-- compare-instruments.ts
|   |   |-- integrations/
|   |   |   `-- b3/
|   |   |       |-- domain/
|   |   |       |   `-- cotahist-layout.ts
|   |   |       |-- application/
|   |   |       |   `-- sync-b3-cotahist.ts
|   |   |       `-- infrastructure/
|   |   |           |-- b3-cotahist-source.ts
|   |   |           |-- b3-cotahist-parser.ts
|   |   |           `-- b3-market-writer.ts
|   |   `-- public/
|   |       |-- market-dtos.ts
|   |       `-- market-queries.ts
|   |
|   |-- regulatory/
|   `-- platform/
|
`-- shared/
```

As classes devem ser compostas por contratos pequenos. Não será criada uma classe genérica `B3PublicProvider` responsável simultaneamente por download, parsing, persistência e consulta.

## 5. Modelo de domínio

### Asset

Representa o valor mobiliário ou ativo econômico, independentemente do ticker usado para negociá-lo.

```text
id
issuer_id?       vínculo opcional com Issuer do contexto regulatório
name
type
currency
status
created_at
updated_at
```

### Instrument

Representa o instrumento negociável na B3.

```text
id
asset_id
ticker
isin?
market
market_type
specification?
status
valid_from?
valid_to?
created_at
updated_at
```

O ticker não deve ser usado como chave primária. No MVP COTAHIST, a identidade natural persistida é `market + ticker + market_type`; o UUID continua sendo a chave primária. O número de distribuição varia após eventos corporativos sem representar, por si só, um novo instrumento e por isso pertence à observação diária.

Uma futura fonte cadastral com vigência temporal pode promover uma identidade oficial mais forte, preservando compatibilidade por aliases e UUID.

### InstrumentPrice

Representa uma observação diária não ajustada.

```text
id
instrument_id
reference_date
distribution_number?
currency
open
high
low
average
close
best_bid?
best_ask?
trades
quantity
volume
source_file_id
created_at
```

Restrição canônica inicial:

```text
unique(instrument_id, reference_date)
```

Preços e volumes monetários devem usar `Decimal`. Datas de pregão devem usar tipo `Date`, sem conversão implícita de fuso horário.

### FinancialEntityAlias

Suporta resolução determinística de linguagem natural.

```text
id
entity_type
entity_id
alias
normalized_alias
source
priority
created_at
```

Aliases automáticos podem incluir ticker, nome do ativo, razão social e nome comercial. Curadoria manual deve ter prioridade sobre aliases gerados.

## 6. Integração opcional com o contexto regulatório

`Issuer` continua pertencendo ao contexto `regulatory`. O contexto `market` pode armazenar `issuer_id` opcional, mas não assume que toda linha da B3 possui correspondência inequívoca com uma companhia CVM.

O vínculo deve usar identificadores oficiais quando disponíveis. Correspondência apenas por nome nunca deve ser persistida automaticamente como definitiva.

## 7. Rastreamento genérico de ingestão

O rastreamento atual foi criado em torno do enum CVM `Dataset`. Para permitir B3, BACEN e outros providers, ele deve evoluir para identidade composta por:

```text
provider             exemplo: CVM, B3
resource             exemplo: CAD, IPE, COTAHIST
external_id
reference_date?
source_url
```

As garantias existentes devem ser preservadas:

- checksum SHA-256;
- arquivo bruto imutável;
- chave de object storage;
- ETag e Last-Modified quando fornecidos;
- estado de descoberta, download e processamento;
- run e correlation ID;
- erros por estágio;
- métricas de linhas lidas, normalizadas e rejeitadas;
- reprocessamento explícito com `force`;
- idempotência por provider, resource, external ID e checksum.

A migração deve manter compatibilidade com os registros CVM existentes.

## 8. Fonte pública B3 do MVP

O MVP usará somente a série histórica COTAHIST publicada pela B3.

Pipeline:

```text
descobrir arquivo
  -> verificar estado remoto
  -> baixar para arquivo temporário
  -> validar tamanho e checksum
  -> armazenar artefato bruto
  -> extrair ZIP com limites de segurança
  -> ler TXT de largura fixa
  -> validar header e trailer
  -> normalizar registros de cotação
  -> escrever em lotes
  -> concluir run
```

O layout deve ser versionado em código e coberto por fixtures. Alteração desconhecida de tamanho, tipo de registro ou campos obrigatórios deve interromper o processamento, em vez de produzir dados silenciosamente incorretos.

## 9. Segurança e resiliência da ingestão

- timeout separado para descoberta e download;
- limite máximo de download;
- limite de conteúdo descompactado;
- limite de entradas no ZIP;
- proteção contra path traversal;
- verificação de espaço temporário;
- streaming do arquivo, evitando carregá-lo integralmente na memória;
- escrita em lotes e transações de tamanho controlado;
- retry exponencial pela BullMQ;
- lock por arquivo/recurso;
- cleanup garantido dos temporários;
- logs sem credenciais ou payloads excessivos.

Um arquivo com rejeições parciais somente poderá ser marcado como processado se os limites de qualidade configurados forem atendidos. Violações estruturais devem falhar o arquivo inteiro.

## 10. Política de sincronização

### Backfill inicial

O backfill deve ser solicitado por intervalo de anos e criar um job independente para cada arquivo anual. Isso permite retry, visibilidade e reprocessamento isolados.

### Atualização corrente

A frequência será definida conforme o arquivo oficial selecionado e sua publicação. O sistema não deve inferir disponibilidade apenas pelo calendário; deve registrar checagem, mudança e processamento separadamente.

Nunca executar download ou parsing dentro de request HTTP ou chamada MCP.

## 11. API administrativa

Rotas sugeridas:

```text
POST /internal/integrations/b3/cotahist/sync
POST /internal/integrations/b3/cotahist/backfill
GET  /internal/integrations/b3/jobs/:id
GET  /internal/integrations/b3/files
```

As rotas reutilizam autenticação administrativa, retornam `202 Accepted` e expõem `jobId` e `correlationId`.

## 12. Consultas públicas de aplicação

Consultas são feitas exclusivamente no PostgreSQL. Redis pode armazenar resultados derivados e resolução de aliases, mas não é fonte canônica.

### Resolução

```text
resolveFinancialEntity(query, limit)
```

Busca por ticker exato, ISIN, alias e nome normalizado. O resultado deve declarar ambiguidade e tipo de correspondência.

### Histórico

```text
getInstrumentHistory(instrumentId, from, to)
```

Limites obrigatórios de intervalo e quantidade de pontos evitam respostas MCP excessivas.

### Desempenho

```text
getInstrumentPerformance(instrumentId, from, to)
```

Definição do MVP:

```text
variation_percent = ((final_close / initial_close) - 1) * 100
```

`initial_close` é o primeiro fechamento disponível no intervalo e `final_close` é o último. O retorno deve declarar que a métrica é variação de preço de fechamento não ajustado.

Máxima e mínima devem indicar explicitamente se usam `high/low` intraday ou preços de fechamento.

## 13. Tools MCP do MVP

### resolve_financial_entity

Input:

```json
{
  "query": "Petrobras",
  "limit": 10
}
```

Output:

```json
{
  "query": "Petrobras",
  "matches": [
    {
      "entityType": "instrument",
      "instrumentId": "uuid",
      "ticker": "PETR4",
      "name": "Petrobras PN",
      "matchType": "alias"
    }
  ],
  "ambiguous": true
}
```

### get_asset

Aceita `instrumentId` preferencialmente e ticker como conveniência. Retorna identidade, moeda, mercado, cobertura e origem.

### get_asset_history

Aceita instrumento resolvido, datas ISO e limite de pontos. Retorna preços ordenados, cobertura efetiva, fonte e warnings.

### get_asset_performance

Aceita intervalo explícito ou período suportado. Retorna primeiro e último pregão usados, variação, máxima, mínima e semântica da métrica.

### compare_assets

Aceita de dois a dez instrumentos. Cada série é calculada de forma independente e o resultado informa diferenças de cobertura ou dados ausentes.

Todas as tools devem:

- usar schemas Zod de entrada e saída;
- devolver `structuredContent`;
- limitar payload;
- preservar warnings;
- informar fonte e frescor;
- nunca apresentar preço histórico como cotação em tempo real;
- nunca emitir recomendação financeira.

## 14. Cache

Redis poderá ser usado para:

```text
market:resolve:<query-normalizada>
market:instrument:<id>
market:performance:<id>:<from>:<to>
```

As chaves devem possuir versão de schema e TTL. Escritas no catálogo ou em preços precisam invalidar as entradas derivadas afetadas.

Tokens OAuth não fazem parte do MVP.

## 15. APIs B2B futuras

Quando houver contrato, credenciais e documentação oficial, adapters autenticados poderão ser adicionados em:

```text
src/contexts/market/integrations/b3/authenticated/
```

Componentes esperados:

```text
B3AuthClient
B3AuthenticatedHttpClient
ClientCredentialsTokenProvider
MtlsAgentFactory
```

OAuth, certificados, retry e rate limiting permanecem encapsulados na infraestrutura. Nenhum caso de uso deve conhecer `client_id`, `client_secret` ou detalhes de mTLS.

Não serão criadas abstrações especulativas para essas APIs antes de seus contratos reais estarem disponíveis.

## 16. Qualidade e observabilidade

Métricas mínimas:

- arquivos descobertos, modificados e processados;
- bytes baixados;
- duração por estágio;
- linhas lidas, aceitas e rejeitadas;
- instrumentos criados e atualizados;
- preços inseridos e atualizados;
- cache hit/miss;
- falhas e retries por arquivo.

Logs devem carregar `provider`, `resource`, `externalId`, `runId`, `jobId` e `correlationId` quando aplicável.

## 17. Estratégia de testes

### Unitários

- leitura posicional de cada campo COTAHIST;
- header, detalhe e trailer;
- conversão decimal e datas;
- normalização de ticker e aliases;
- filtros de tipos de mercado;
- cálculos de desempenho;
- períodos vazios e divisão por zero;
- ambiguidades de resolução.

### Integração

- persistência em lote;
- idempotência pelo checksum;
- reprocessamento forçado;
- rollback em falha estrutural;
- vínculo opcional com emissor CVM;
- invalidação de cache.

### E2E

- subir PostgreSQL e Redis isolados;
- aplicar migrations de produção;
- servir fixture ZIP semelhante ao arquivo oficial;
- processar a fila duas vezes;
- confirmar ausência de duplicatas;
- chamar as tools por um cliente MCP real;
- confirmar fonte, frescor e warnings.

## 18. Ordem de implementação

1. Registrar ADR do contexto `market`, fonte COTAHIST e semântica não ajustada.
2. Validar permissão de uso e redistribuição no produto MAG.
3. Congelar fixtures e contrato do layout oficial.
4. Generalizar o rastreamento de artefatos sem quebrar a CVM.
5. Criar schema e migration de `Asset`, `Instrument`, `InstrumentPrice` e aliases.
6. Criar contratos de domínio e repositórios.
7. Implementar source, extração segura e parser COTAHIST.
8. Implementar normalização e persistência em lote.
9. Integrar fila, worker, backfill, schedules e endpoints administrativos.
10. Implementar resolução e consultas do contexto `market`.
11. Registrar as cinco tools no MCP existente.
12. Adicionar métricas, logs e documentação operacional.
13. Executar lint, TypeScript, testes unitários, integração e E2E.
14. Revisar a implementação contra este blueprint, SOLID, composição, correção financeira e riscos operacionais.

## 19. Critérios de aceite do MVP

- um arquivo oficial ou fixture compatível é ingerido sem carregamento integral em memória;
- executar o mesmo arquivo duas vezes não duplica ativos, instrumentos ou preços;
- falhas deixam run, arquivo e estágio auditáveis;
- a MAG resolve consultas como `Petrobras`, `PETR4` e `Vale` com ambiguidade explícita;
- histórico e desempenho usam somente dados previamente persistidos;
- comparações informam cobertura desigual;
- toda resposta declara fonte, frescor e natureza não ajustada dos preços;
- chamadas MCP não acessam a B3 diretamente;
- integração CVM continua funcional e seus testes permanecem verdes;
- nenhuma funcionalidade é apresentada como tempo real ou recomendação de investimento.

## 20. Evolução posterior

Após o MVP estabilizado:

1. cadastro diário oficial de instrumentos;
2. séries e composição de índices oficiais;
3. eventos corporativos e preços ajustados, com metodologia documentada;
4. indicadores BACEN em adapter próprio;
5. correlação ampliada entre instrumentos B3 e emissores CVM;
6. APIs B2B da B3 mediante contrato e credenciais;
7. avaliação de extração do contexto `market` para serviço separado somente se volume, escalabilidade ou isolamento operacional justificarem.
