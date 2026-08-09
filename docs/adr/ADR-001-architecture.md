# ADR-001 — Monólito modular, DDD e BullMQ

## Decisão

Adotar monólito modular em TypeScript com Express. Os bounded contexts iniciais são Catalog, Regulatory e Platform. Casos de uso dependem de interfaces; Prisma, CVM, filesystem e BullMQ são adapters de infraestrutura.

API e worker usam a mesma base de código e processos distintos. PostgreSQL é a fonte canônica. BullMQ sobre Redis fornece fila, retry, backoff e locking.

## Consequência

Esta decisão substitui a fila PostgreSQL proposta no plano original. Redis passa a ser dependência operacional obrigatória, mas dados de domínio e auditoria não dependem dele.
