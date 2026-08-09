# ADR-002 — Datasets CVM da primeira versão

## Decisão

Cobrir todas as companhias abertas usando CAD, IPE, DFP e ITR. CAD usa o snapshot atual. O backfill padrão é assimétrico e configurável: dois anos para IPE e cinco anos para DFP/ITR.

IPE é tratado como divulgação oficial, não notícia jornalística. DFP e ITR são normalizados em fatos financeiros por emissor, período, demonstração, conta, consolidação e versão.

## Garantias

Cada arquivo preserva URL, checksum SHA-256, tamanho, data de coleta, run e chave de object storage. Um checksum repetido é idempotente; uma reapresentação com novo conteúdo cria evidência versionada.
