/**
 * Load test of the events/stream hub (F22.8, ADR-032 §5): one replica holding STREAMS open streams
 * of one tenant while approvals are decided. Measures how long streams take to open, the push
 * latency from the decision to the event on every stream of the requester, the latency of an
 * unrelated request while every stream of the tenant reads, the replica ceiling, and the cost in
 * memory and Redis connections. Report: docs/perf/events-hub-<date>.md.
 *
 *   GATEWAY_URL=http://localhost:4100 STREAMS=2000 ROUNDS=20 GATEWAY_PID=<pid> \
 *     pnpm tsx perf/events/hub.ts
 *
 * Needs the dev stack after `pnpm db:seed`, with `rh_colaboradores_list` crawled and enabled. It
 * creates the `perf-ev-*` users once and leaves the tenant's events settings as it found them.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const EVENT = 'gateway_approval_updated';
const TOOL = 'rh_colaboradores_list';
const PER_SUBJECT = 50;
const PASSWORD = 'perf-ev-password-only-for-dev';

const base = process.env.GATEWAY_URL ?? 'http://localhost:4100';
const total = Number(process.env.STREAMS ?? 2000);
const rounds = Number(process.env.ROUNDS ?? 20);
const pid = process.env.GATEWAY_PID;
const redisContainer = process.env.REDIS_CONTAINER;

const log = (...a: unknown[]) => console.log(...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : NaN;
};
const summary = (xs: number[]) => `n=${xs.length} p50=${pct(xs, 50).toFixed(0)} p95=${pct(xs, 95).toFixed(0)} p99=${pct(xs, 99).toFixed(0)} max=${Math.max(...xs).toFixed(0)} ms`;
const rssMb = () => (pid ? Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))![1]) / 1024 : NaN);
const redisClients = () =>
  redisContainer ? execFileSync('docker', ['exec', redisContainer, 'redis-cli', 'CLIENT', 'LIST'], { encoding: 'utf8' }).trim().split('\n').length : NaN;

async function admin<T>(token: string, method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}/admin/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'x-tenant': 'dev', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (res.status === 204 ? undefined : await res.json()) as T };
}

async function login(username: string, password: string): Promise<string> {
  const res = await fetch(`${base}/admin/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  if (!res.ok) throw new Error(`login ${username}: HTTP ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

function rpc(token: string, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'events-hub-perf', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/events': {} } },
        },
      },
    }),
    ...(signal ? { signal } : {}),
  });
}

interface Stream {
  sub: number;
  abort: AbortController;
  /** approvalId → arrival time */
  arrivals: Map<string, number>;
  active: Promise<number>;
}

/** Opens one stream and keeps reading it in the background. Resolves `active` with the open time. */
function openStream(token: string, sub: number): Stream {
  const abort = new AbortController();
  const arrivals = new Map<string, number>();
  const t0 = performance.now();
  const active = (async () => {
    const res = await rpc(token, 'events/stream', { name: EVENT, arguments: {}, cursor: null, heartbeatMs: 30_000 }, abort.signal);
    if (!res.headers.get('content-type')?.includes('text/event-stream')) throw new Error(`stream refused: ${await res.text()}`);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let opened: (v: number) => void = () => undefined;
    const ready = new Promise<number>((r) => (opened = r));
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          let i: number;
          while ((i = buffer.indexOf('\n\n')) >= 0) {
            const data = buffer
              .slice(0, i)
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim())
              .join('');
            buffer = buffer.slice(i + 2);
            if (!data) continue;
            const m = JSON.parse(data) as { method?: string; params?: { data?: { approvalId?: string } } };
            if (m.method === 'notifications/events/active') opened(performance.now() - t0);
            if (m.method === 'notifications/events/event' && m.params?.data?.approvalId) arrivals.set(m.params.data.approvalId, performance.now());
          }
        }
      } catch {
        // aborted at the end
      }
    })();
    return ready;
  })();
  return { sub, abort, arrivals, active };
}

/** A call of perf-ev-0 held for approval; retries while the new policies reach the snapshot. */
async function holdCall(root: string): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const size = Math.floor(Math.random() * 50) + 1;
    const play = await admin<{ result: { content: Array<{ text: string }> } }>(root, 'POST', '/playground/call', { tool: TOOL, arguments: { size }, subject: { sub: 'perf-ev-0', roles: ['agent'] } });
    const held = JSON.parse(play.body.result.content[0]!.text) as { details?: { approvalId?: string } };
    if (held.details?.approvalId) return held.details.approvalId;
    await sleep(1_000);
  }
  throw new Error('the call was never held for approval: check the policies of perf-ev-0');
}

async function main(): Promise<void> {
  const root = await login('admin', 'admin');
  const subjects = Math.ceil(total / PER_SUBJECT);

  // users perf-ev-0..n (perf-ev-0 asks for the approvals and decides them with a session)
  const existing = await admin<{ items: Array<{ id: string; username: string }> }>(root, 'GET', '/users?limit=500');
  const tokens: string[] = [];
  for (let i = 0; i < subjects; i++) {
    const username = `perf-ev-${i}`;
    let user = existing.body.items.find((u) => u.username === username);
    if (!user) user = (await admin<{ id: string; username: string }>(root, 'POST', '/users', { username, password: PASSWORD, roles: ['agent'] })).body;
    const t = await admin<{ token: string }>(root, 'POST', `/users/${user.id}/tokens`, { name: `perf-ev-${Date.now()}`, expiresInDays: 1 });
    tokens.push(t.body.token);
  }
  const requester = await login('perf-ev-0', PASSWORD);

  const tools = await admin<{ items: Array<{ id: string; name: string; state: string }> }>(root, 'GET', `/tools?q=${TOOL}&limit=50`);
  const tool = tools.body.items.find((t) => t.name === TOOL);
  if (!tool) throw new Error(`${TOOL} not found: crawl the rh source first`);
  if (tool.state !== 'enabled') await admin(root, 'POST', `/tools/${tool.id}/enable`);

  const before = (await admin<Record<string, unknown>>(root, 'GET', '/settings/events')).body;
  const rules: string[] = [];
  const streams: Stream[] = [];
  try {
    await admin(root, 'PUT', '/settings/events', { enabled: true, maxStreamsPerSubject: PER_SUBJECT });
    for (const effect of ['allow', 'require_approval']) {
      rules.push((await admin<{ id: string }>(root, 'POST', '/policies', { subjectType: 'user', subject: 'perf-ev-0', effect, toolPattern: TOOL, description: 'perf events hub' })).body.id);
    }
    await sleep(1_000);

    const rss0 = rssMb();
    const redis0 = redisClients();
    log(`opening ${total} streams of ${subjects} subjects on ${base}`);
    const tOpen = performance.now();
    for (let i = 0; i < total; i += 100) {
      const batch = Array.from({ length: Math.min(100, total - i) }, (_, k) => openStream(tokens[Math.floor((i + k) / PER_SUBJECT)]!, Math.floor((i + k) / PER_SUBJECT)));
      streams.push(...batch);
      await Promise.all(batch.map((s) => s.active));
    }
    const openMs = performance.now() - tOpen;
    const activeMs = await Promise.all(streams.map((s) => s.active));
    await sleep(2_000);
    const rss1 = rssMb();
    const redis1 = redisClients();
    log(`opened in ${(openMs / 1000).toFixed(1)} s; time to active: ${summary(activeMs)}`);
    log(`gateway RSS ${rss0.toFixed(0)} → ${rss1.toFixed(0)} MB (${(((rss1 - rss0) * 1024) / total).toFixed(1)} KB/stream); Redis clients ${redis0} → ${redis1}`);

    const extra = await rpc(tokens.at(-1)!, 'events/stream', { name: EVENT, arguments: {}, cursor: null });
    const refused = (await extra.json()) as { error?: { code: number } };
    log(`stream ${total + 1}: ${refused.error ? `refused with ${refused.error.code}` : 'accepted (cap not reached)'}`);

    const mine = streams.filter((s) => s.sub === 0);
    const push: number[] = [];
    const quiet: number[] = [];
    const busy: number[] = [];
    let missing = 0;
    for (let r = 0; r < rounds; r++) {
      const approvalId = await holdCall(root);

      const q0 = performance.now();
      await rpc(tokens[1]!, 'events/list', {});
      quiet.push(performance.now() - q0);

      const decided = await admin(requester, 'POST', `/approvals/${approvalId}/approve`, {});
      if (decided.status !== 200) throw new Error(`approve: HTTP ${decided.status}`);
      const t = performance.now();
      // every stream of the tenant reads ~2.1 s after the wake-up: probe an unrelated request then
      await sleep(2_100);
      const b0 = performance.now();
      await rpc(tokens[1]!, 'events/list', {});
      busy.push(performance.now() - b0);

      const deadline = t + 10_000;
      while (performance.now() < deadline && mine.some((s) => !s.arrivals.has(approvalId))) await sleep(20);
      for (const s of mine) {
        const at = s.arrivals.get(approvalId);
        if (at === undefined) missing += 1;
        else push.push(at - t);
      }
      const others = streams.filter((s) => s.sub !== 0 && s.arrivals.has(approvalId)).length;
      if (others) throw new Error(`${others} streams of other subjects received ${approvalId}`);
      await sleep(500);
    }
    log(`push latency, decision → event (${mine.length} streams × ${rounds} rounds): ${summary(push)}; missing ${missing}`);
    log(`events/list latency, idle: ${summary(quiet)}`);
    log(`events/list latency, while ${total} streams read: ${summary(busy)}`);
  } finally {
    for (const s of streams) s.abort.abort();
    for (const id of rules) await admin(root, 'DELETE', `/policies/${id}`);
    await admin(root, 'PUT', '/settings/events', before);
  }
  await sleep(1_500);
  const metrics = await (await fetch(`${base}/metrics`)).text();
  log(`after close: ${/^mcp_event_streams_active (\S+)/m.exec(metrics)?.[1] ?? '?'} streams active; RSS ${rssMb().toFixed(0)} MB; Redis clients ${redisClients()}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
