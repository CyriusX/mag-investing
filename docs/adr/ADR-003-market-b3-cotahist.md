# ADR-003 — Contexto de mercado e COTAHIST B3

## Decisão

Adicionar `market` como bounded context do monólito modular. A B3 é um adapter desse contexto, não o modelo público da aplicação.

O MVP ingere arquivos anuais COTAHIST de forma assíncrona pelo worker existente. PostgreSQL permanece a fonte canônica; Redis/BullMQ executa filas, retries e locking; o armazenamento bruto preserva cada artefato por checksum.

Ativo, instrumento negociável e emissor são identidades distintas. O vínculo de um ativo com `Issuer` é opcional. Preços são associados ao instrumento, nunca diretamente ao emissor.

No MVP, instrumentos COTAHIST são identificados naturalmente por `market + ticker + market_type`. `distribution_number` é preservado em cada preço: o piloto oficial confirmou que ele muda ao longo do histórico do mesmo ticker e incluí-lo na identidade fragmenta cobertura, resolução e desempenho.

## Semântica financeira

As séries COTAHIST não são ajustadas por inflação, dividendos, bonificações, subscrições, desdobramentos ou grupamentos. Desempenho no MVP significa exclusivamente variação do preço de fechamento não ajustado entre o primeiro e o último pregão disponíveis no intervalo.

As respostas públicas devem informar fonte, cobertura, frescor e essa limitação. O produto não apresenta esses dados como tempo real nem como recomendação financeira.

## Consequências

Novos produtos B3 terão adapters próprios; não haverá um provider monolítico responsável por múltiplos layouts. APIs B2B, índices, indicadores BACEN e preços ajustados permanecem fora do MVP.
