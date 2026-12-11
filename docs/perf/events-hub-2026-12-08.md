# Teste de carga do hub de eventos (F22.8)

**Objetivo:** confirmar que uma réplica segura o teto padrão de streams `events/stream` (2 000) sem vazar conexões Redis, entrega o evento de aprovação a todos os streams do solicitante e não degrada o resto do gateway quando uma decisão acorda os streams (ADR-032 §5).

**Resultado:** ✅ depois de uma correção feita durante o próprio teste.
- **Entrega:** 2 000 streams abertos, 1 000 entregas sem perda e p95 de 2,19 s entre a decisão e o evento. A janela de settle de 2 s responde pela maior parte desse tempo.
- **Teto e Redis:** o stream 2 001 é recusado com `-32025`, e a réplica mantém uma única conexão Redis extra.
- **Correção:** na primeira rodada, cada decisão acordava todos os streams do tenant. Agora o aviso leva o hash do solicitante e só acorda os streams dele.

## Ambiente
- **Máquina:** VM com AMD EPYC, 6 vCPUs e 11 GB. Tudo roda local: gateway, upstream fake, Postgres 17, Redis e MinIO, do `pnpm dev:infra`.
- **Gateway:** uma instância do bundle de produção (`node dist/main.js`), com Node 22, `LOG_LEVEL=warn` e `NODE_ENV=development` (o banco de dev usa a master key de desenvolvimento, que o modo produção recusa, como na re-medição da F15). O `EVENTS_MAX_STREAMS_PER_REPLICA` ficou no padrão de 2 000.
- **Tenant:** `dev` do seed, com `events.enabled` e `maxStreamsPerSubject: 50`.
- **Carga:** script [`perf/events/hub.ts`](../../perf/events/hub.ts).
  - Abre 2 000 streams de 40 usuários (`perf-ev-0` a `perf-ev-39`, 50 streams cada), em lotes de 100, com `heartbeatMs` de 30 s.
  - Faz 20 rodadas. Em cada uma, uma chamada de `perf-ev-0` fica retida para aprovação e é aprovada pela Admin API com sessão. O script mede quando o evento chega a cada um dos 50 streams de `perf-ev-0`.
  - Mede um `events/list` de outro usuário antes da decisão (ocioso) e 2,1 s depois dela, quando os streams acordados leem.

## Resultados

| Medida | 1ª rodada: aviso por tenant | Depois: aviso por sujeito |
|---|---|---|
| Abrir 2 000 streams | 5,9 s | 6,8 s |
| Tempo até `active` (p50 / p95 / máx.) | 166 / 315 / 398 ms | 181 / 380 / 530 ms |
| RSS do gateway (antes → com 2 000 streams) | 264 → 398 MB (~68 KB/stream) | 195 → 317 MB (~63 KB/stream) |
| Conexões Redis (antes → com 2 000 streams) | 12 → 12 | 10 → 11 |
| Stream 2 001 | `-32025` | `-32025` |
| Entrega decisão → evento (p50 / p95 / máx.) | 2 207 / 2 978 / 3 043 ms | **2 123 / 2 189 / 2 277 ms** |
| Entregas perdidas (50 streams × 20 rodadas) | 0 | 0 |
| Eventos entregues a streams de outros sujeitos | 0 | 0 |
| `events/list` ocioso (p50 / p95) | 17 / 25 ms | 20 / 28 ms |
| `events/list` enquanto os streams acordados leem (p50 / p95) | 831 / 1 057 ms | **45 / 80 ms** |
| Streams ativos depois de fechar os clientes | 0 | 0 |

Na primeira rodada, as conexões Redis não mudaram porque a assinatura pub/sub da réplica já existia de uma rodada anterior com o mesmo processo. Na segunda, o processo era novo, e a assinatura foi a única conexão a mais.

## O que o teste mostrou
- **Rebanho por decisão (corrigido).** Na primeira versão do ADR-032, o aviso em `events:wake` levava só o tenant. Cada decisão fazia os 2 000 streams do tenant rodarem a query do poll quase ao mesmo tempo, 2,1 s depois do aviso. O pool do Postgres enfileirava tudo, e um request sem relação levava 831 ms no p50.
  - Agora o aviso leva também o hash de escopo do solicitante (`sha256(tenantId\0sub)`, o mesmo do cursor, nunca o sujeito em claro). Cada réplica acorda só os streams desse sujeito.
  - Resultado: 50 leituras por decisão em vez de 2 000, e o request sem relação ficou em 45 ms no p50.
  - Um aviso só com o tenant ainda acorda todos os streams dele, para fontes futuras que não saibam o sujeito.
- **Latência de entrega.** Ela é dominada pela janela de settle (`SETTLE_MS` = 2 s, mais 100 ms), que existe para não perder decisões de transações concorrentes. Sem o rebanho, a cauda ficou a menos de 200 ms dessa janela.
- **Custo em regime.** Mesmo sem decisões, cada stream lê no próprio heartbeat, para cobrir expirações e avisos perdidos. Com 2 000 streams e heartbeat de 30 s, são cerca de 67 queries por segundo por réplica, espalhadas no tempo, cada uma usando o índice existente.
- **Memória.** São cerca de 60 a 70 KB por stream aberto. Esse número inclui o socket, o `Request`/`Response` web e o estado do SDK. Os 2 000 streams cabem em cerca de 120 MB.

## Limites deste teste
- Uma única réplica e um único tenant. Os 2 000 streams estão no mesmo tenant, o pior caso para o rebanho que o teste encontrou. A entrega entre réplicas é coberta por `events-stream.int.test.ts`.
- Os clientes rodam na mesma máquina que o gateway e disputam CPU com ele, o que tende a piorar os tempos de abertura.
- Postgres e Redis são locais, sem latência de rede.

## Como reproduzir
```bash
pnpm dev:infra
export DATABASE_URL=postgres://gateway:gateway@localhost:15432/gateway
pnpm db:migrate && pnpm db:seed
pnpm dev:upstream                                   # e rodar o crawl da fonte rh
pnpm --filter @mcp-gateway/gateway build
(cd apps/gateway && NODE_ENV=development LOG_LEVEL=warn PORT=4100 node --env-file=.env dist/main.js)
GATEWAY_URL=http://localhost:4100 STREAMS=2000 ROUNDS=20 \
  GATEWAY_PID=<pid do gateway> REDIS_CONTAINER=<container do redis> \
  pnpm tsx perf/events/hub.ts
```
O script cria os usuários `perf-ev-*` na primeira execução. Ao final, ele remove as regras de política que criou e devolve as settings de eventos do tenant ao estado anterior.
