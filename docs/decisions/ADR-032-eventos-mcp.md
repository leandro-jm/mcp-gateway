# ADR-032: Eventos MCP (extensão `io.modelcontextprotocol/events`)

- Status: aceito
- Data: 2026-12-08
- Depende de: ADR-003, ADR-016, ADR-021, ADR-031
- Referências: [Events extension](https://modelcontextprotocol.io/extensions/events/overview), SEP-3415, `modelcontextprotocol/ext-events` (`specification/beta/events/events.mdx`)

## Contexto
A extensão Events (Beta; SEP-3415 Final) deixa um servidor MCP publicar um catálogo de eventos (`events/list`) que o cliente consome de três formas:

| Modo | Método | Estado no servidor |
|---|---|---|
| Poll | `events/poll` | Nenhum. O cursor carrega a posição |
| Push | `events/stream` (POST que vira SSE) | Só enquanto o request está aberto |
| Webhook | `events/subscribe` / `events/unsubscribe` | Assinatura durável com TTL, verificação do endpoint por challenge, cursor por assinatura |

A extensão exige a spec 2026-07-28 ou posterior, que o gateway já atende (ADR-021).

O caso de uso mais claro hoje é a aprovação humana (ADR-031):

- O agente recebe um link `/approvals/<id>` e tenta de novo às cegas, sem saber quando o humano decidiu.
- A aprovação também pode expirar sem que o agente saiba.

Reagir a mudanças de dados do upstream ("colaborador admitido") também tem valor, mas custa bem mais. Uma avaliação do primeiro rascunho deste ADR contra o código e a spec mostrou três problemas:

- **Executor:** o pipeline de execução de tools (`apps/gateway/src/proxy/executor.ts`) só existe no gateway. O crawler não tem executor, `CredentialManager`, PII nem rate limiter.
- **PII:** os tokens são presos ao sujeito que vê a resposta (`apps/gateway/src/proxy/pii.ts:32`). Um dado lido uma vez e entregue a vários assinantes não pode ser redigido na leitura.
- **Policy:** regras com condição sobre argumentos tornam "pode chamar a tool de origem" insuficiente para decidir quem pode receber cada evento.

Restrições do SDK (`@modelcontextprotocol/server@2.3.1`):

- **O que ele não tem:** `events/*`, e o roteador de `subscriptions/listen` só conhece `tools`, `prompts` e `resources`.
- **O que ele aceita:** handlers de métodos personalizados (`setRequestHandler(method, {params, result}, …)`) e resposta SSE por request.
- **O que bloqueia o streaming hoje:**
  - O `McpSurface` (`apps/gateway/src/mcp/surface.ts`) bufferiza a resposta inteira (`arrayBuffer()`).
  - O `toWebRequest` é chamado sem `signal`, então a desconexão do cliente não cancela o request.

## Decisão

### 1. Escopo em fases
| Fase | Conteúdo | Onde |
|---|---|---|
| A | Eventos de aprovação por **poll** e **push** | F22 |
| B | Fontes `polled` sobre tools `read` (dados do upstream) | Novo ADR antes de implementar (seção 8) |
| C | Modo **webhook** | Adiado até a extensão sair de Beta (seção 9) |

**Regras gerais:**
- **Clientes:** só 2026-07-28. O registro dos handlers depende da era do request: em clientes 2025, `events/*` responde `-32601`.
- **Feature flag:** a extensão só é anunciada em `server/discover`, em `capabilities.extensions["io.modelcontextprotocol/events"]`, quando `tenants.settings.events.enabled = true` (padrão `false`).
- **`listChanged`:** fica `false`. O catálogo da fase A é fixo, e o SDK não roteia `eventsListChanged`.
- **Superfícies:** `/mcp`, `/mcp/s/:slug` e `/mcp/omni`. `/mcp/observability` fica de fora.

### 2. Evento `gateway_approval_updated`
- **Quando é emitido:** um pedido de aprovação do próprio principal muda para `approved`, `rejected` ou `expired`.
- **Argumentos (`inputSchema`):** `{ approvalId?: string }`. Sem `approvalId`, o evento cobre todos os pedidos do principal.
- **Payload (`payloadSchema`):**
  - `approvalId`, `status`, `toolName`, `decidedAt`, `expiresAt` e `link`;
  - nunca argumentos, prévia ou nota de decisão.
- **`eventId`:** `"<approvalId>:<status>"`, determinístico. Uma releitura dá o mesmo id, e o cliente deduplica.
- **Escopo:**
  - Sempre `requester_sub = principal.sub` no tenant do principal. Um `gateway-admin` também só vê os próprios pedidos.
  - Não há regra de policy para eventos nesta fase. O seletor `event:` fica para a fase B, se for preciso.
- **Pedido de outro sujeito ou inexistente:** devolve `NotFound` (`-32023`), sem distinguir os dois casos.
- **Descrição:** vem do catálogo i18n, nos três locales.

### 3. Fonte de verdade e cursor (Postgres, sem log separado)
- **Fonte:** a própria `approval_requests`. Os eventos são derivados de colunas que já existem, sem coluna nova:
  - **Decisão:** `decided_at` não nulo dá um evento `approved` ou `rejected` naquele instante. Uma aprovação já consumida, ou que expirou sem uso, continua contando como `approved`.
  - **Expiração:** com `status` em `pending`, `approved` ou `expired` e `expires_at` já passado, há um evento `expired` em `expires_at`. Isso vale também para uma aprovação que expirou sem ser usada.
    - O evento existe assim que `expires_at` passa, mesmo antes de o job de manutenção marcar o status. Como o instante é sempre `expires_at`, a marcação posterior não gera outro evento.
    - Pedidos rejeitados e aprovações consumidas não expiram.
- **Leitura:**
  - Uma consulta (`UNION ALL` dos dois tipos) busca os eventos com instante em `(posição, now() − 2 s]`, ordenados por `(instante, id, tipo)`. A janela de 2 s absorve commits atrasados.
  - Como o TTL de uma aprovação é de no máximo 24 h, a consulta também filtra `created_at > início − 24 h`. Assim ela usa o índice `(tenant_id, created_at)` que já existe, sem migration.
  - Não há escrita dupla (banco + log), então não há perda de evento num crash.
- **Cursor:**
  - É opaco: `base64url` da posição `(instante, id, tipo)` mais o hash de tenant e sujeito, com HMAC de uma chave derivada da data key do tenant.
  - Cursor de outro tenant, de outro principal ou adulterado devolve `InvalidParams`.
  - `cursor: null` começa em "agora".
  - Um cursor anterior ao teto de replay (7 dias, dentro da retenção de 30 dias das aprovações), ou ao piso de `maxAgeMs`, é reposicionado nesse limite e devolve `truncated: true`, nunca erro.

### 4. Poll
- **Handlers:** `events/list` e `events/poll` são registrados no `Server` montado a cada request, em modo JSON.
- **Header `Mcp-Name`:**
  - É obrigatório e precisa ser igual a `params.name`, inclusive com o sentinel Base64 decodificado. O SDK não confere esse header para métodos que não conhece.
  - Se faltar ou divergir, o gateway devolve HTTP 400 `HeaderMismatch` (`-32020`).
- **Limites:** `maxEvents` tem padrão 100 e teto 500. Se houver mais, `hasMore: true`.
- **`nextPollMs`:** vem de `events.pollIntervalMs` (padrão 5 s, piso 1 s).
- **Rate limit:** usa um balde próprio de eventos por principal. Assim, a espera por uma aprovação não consome o limite das tools.

### 5. Push (`events/stream`)
- **Mudanças no `McpSurface`:**
  - fazer pipe do `res.body` para `reply.raw` em vez de bufferizar;
  - passar um `AbortSignal` ligado ao `close` de `reply.raw` para o `toWebRequest`.
- **Modo de resposta:** `events/stream` usa `responseMode: 'auto'`. Erros de validação (`NotFound`, `InvalidParams`) saem como JSON-RPC imediato, sem abrir o stream, como a spec exige. O primeiro `notifications/events/active` promove a resposta para SSE.
- **Despertar entre réplicas:**
  - Uma decisão publica no canal `events:wake` (pub/sub Redis) o id do tenant e o hash de escopo do solicitante (`sha256(tenantId\0sub)`, o mesmo do cursor), depois do commit. O sujeito nunca vai em claro. Expirações não publicam nada: elas são previsíveis, e o próprio timer as encontra.
  - Cada réplica mantém uma assinatura pub/sub compartilhada e, ao receber o aviso, roda a mesma query do poll só para os streams locais daquele sujeito. Uma mensagem só com o id do tenant acorda todos os streams dele.
  - Na primeira versão, o aviso levava só o tenant. O teste de carga da F22.8 mostrou o custo: cada decisão fazia todos os streams do tenant consultarem o Postgres ao mesmo tempo, e um request sem relação subia de 17 ms para 831 ms no p50 com 2 000 streams ([relatório](../perf/events-hub-2026-12-08.md)).
  - Um timer local cobre as expirações e uma mensagem perdida: a cada `heartbeatMs`, a query roda de qualquer forma.
  - O pub/sub é só um despertador. A fonte de verdade continua no Postgres, então perder uma mensagem só atrasa o evento.
- **Mensagens:** `active`, depois `event`, `heartbeat` (que avança o cursor) e `error`. O `heartbeatMs` concedido fica entre 10 s e 60 s (padrão 30 s).
- **`terminated`:** só quando a assinatura acaba de verdade. Os casos são token revogado, tenant que desligou `events.enabled` ou pedido purgado.
- **SIGTERM:** o gateway fecha o stream com o `StreamEventsResult` final, e o cliente reconecta pelo cursor.
- **Limites:**
  - Teto por principal (padrão 5) e por réplica (padrão 2 000). Acima disso, `ResourceExhausted` (`-32025`).
  - O stream fica fora do rate limiter de chamadas e do cap de requests concorrentes, como a spec exige.
- **Afinidade:** não é necessária, porque o stream vive dentro do request.
- **Proxy:** o `docs/deploy.md` passa a documentar o timeout de idle do proxy, que precisa ser maior que o heartbeat.

### 6. Observabilidade e auditoria
- **`CallEvent`:** usa o novo `CallEventKind` `'event'`, uma coluna `text`, sem migration. As analytics de tools filtram `kind = 'tool'` e não são afetadas. Ele é gerado em três casos:
  - `events/list`;
  - polls que devolvem pelo menos um evento;
  - fechamento de um stream, com duração, contagem e motivo do fim.
- **Sem payload:** o `CallEvent` nunca leva payload nem `approvalId`.
- **Métricas:**
  - `mcp_events_delivered_total{mode}`
  - `mcp_event_streams_active`
  - `mcp_events_lag_seconds`
- **Auditoria:** terminação por perda de acesso.

### 7. Isolamento da spec Beta
- **Módulo de protocolo:** os nomes, schemas, códigos de erro (`-32020`…`-32027`) e envelopes ficam todos em `apps/gateway/src/mcp/events/protocol.ts`.
- **Contrato:** é testado contra o schema da spec vendorizado de um commit fixo do `ext-events`.
- **Pacote puro `@mcp-gateway/events`:** cursor assinado, cálculo do instante efetivo e da janela, e validação dos parâmetros.
- **Quando o SDK implementar a extensão:** troca-se só o módulo de protocolo.

### 8. Fase B: requisitos para fontes `polled` (ADR próprio)
Registrados aqui para que o próximo ADR não os redescubra:

- **Onde roda o poller:** dentro do processo do gateway, como worker BullMQ ou agendador com eleição de líder, chamando o `ToolExecutor` com um principal de serviço. A alternativa é extrair o executor para um pacote, mas isso é uma task grande.
- **Payload:**
  - É guardado cru e cifrado com a data key do tenant.
  - A redaction e a projection rodam **por assinante, na entrega**, porque os tokens de PII são por sujeito.
  - A criação de uma fonte é recusada sobre uma tool que tenha regras com condição em argumentos. Se não fosse, o evento vazaria o que a policy filtraria.
- **Log:**
  - Redis Streams por `(tenant, evento)`, com `MAXLEN` imposto e alerta. Em produção o Redis roda com `noeviction` (`docker/docker-compose.prod.yml`), e uma rajada derrubaria o BullMQ e o rate limiter.
  - O matching é por predicado sobre atributos em claro, não por um hash único dos argumentos.
- **`eventId`:** determinístico, `hash(fonte, chave, versão)`.
- **Cursor:** um cursor à frente da cabeça do stream (perda de AOF) devolve `truncated`.

### 9. Fase C: requisitos do webhook (adiado)
Pontos da spec que o desenho precisa respeitar:

- **TTL:**
  - Não existe caminho de recusa: `ttlMs: null` é limitado pelo teto, nunca rejeitado.
  - O grant é o `refreshBefore`.
- **Verificação do endpoint:**
  - É **síncrona** dentro de `events/subscribe`: o endpoint ecoa o `challenge` num corpo 2xx, comparado em tempo constante.
  - Quando falha, devolve `CallbackEndpointError` (`-32027`) com a categoria de `lastError`.
  - Fica em cache por `(principal, url)` e tem rate limit por host de destino.
- **Entrega:**
  - Cursor e watermark **por assinatura**. Um consumer group por tenant não basta.
  - `webhook-id` independente do `eventId`.
  - Envelopes de controle (`gap`, `terminated`, `verification`).
  - Dupla assinatura na rotação do secret.
  - Suspensão por taxa de falha.
  - Jobs BullMQ carregam só referências, nunca payload.
  - SSRF pelo `outboundFetch`, sem redirect.

## Consequências
- **Para os agentes:**
  - Os agentes ficam sabendo quando uma aprovação foi decidida ou expirou, sem tentar de novo às cegas.
  - A fase A não acrescenta log, fila nem dado novo no Redis, só um despertador pub/sub.
- **Mudança transversal:** o `McpSurface` passa a fazer streaming de verdade. Isso também serve a qualquer resposta SSE futura do SDK.
- **Entram no ADR-003:**
  - T23: vazamento entre principais via cursor ou `approvalId`.
  - T24: exaustão por streams.
  - T25: stream que continua depois de revogado o acesso.
- **Risco da spec Beta:** os nomes e formatos podem mudar. Isso é mitigado pela feature flag e pelo módulo de protocolo único.
- **Fora deste ADR:**
  - eventos de dados do upstream (fase B);
  - webhook (fase C);
  - `notifications/events/list_changed`;
  - eventos para clientes 2025;
  - repasse de eventos de upstreams MCP.
