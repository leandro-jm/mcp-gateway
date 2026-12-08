/**
 * Waits for a human approval with MCP events (ADR-032), the way an agent host would: by poll
 * (`events/poll`) or by stream (`events/stream`, SSE). The MCP SDK has no events client yet, so
 * this speaks the 2026-07-28 JSON-RPC directly.
 *
 *   MCP_GATEWAY_TOKEN=<token of the requester> GATEWAY_URL=http://localhost:4000 \
 *   pnpm tsx examples/events-client.ts <approvalId> [poll|stream]
 *
 * The tenant must have events turned on (Settings → Events). The approvalId comes with the
 * APPROVAL_REQUIRED error of the held tool call; without it, every request of the user is watched.
 */
export {};

const EVENT = 'gateway_approval_updated';

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (!v) throw new Error(`set ${k}`);
  return v;
};

const url = `${env('GATEWAY_URL', 'http://localhost:4000')}/mcp`;
const token = env('MCP_GATEWAY_TOKEN');
const approvalId = process.argv[2];
const mode = process.argv[3] === 'stream' ? 'stream' : 'poll';
const args = approvalId ? { approvalId } : {};

interface Occurrence {
  eventId: string;
  timestamp: string;
  data: { approvalId: string; status: 'approved' | 'rejected' | 'expired'; toolName: string };
}

function post(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      'mcp-name': EVENT,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'events-example', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/events': {} } },
        },
      },
    }),
    ...(signal ? { signal } : {}),
  });
}

const settled = (o: Occurrence) => !approvalId || o.data.approvalId === approvalId;

function report(o: Occurrence): void {
  console.log(`${o.timestamp} ${o.data.toolName}: ${o.data.status} (${o.eventId})`);
}

/** Poll loop: honors nextPollMs (with a 1 s floor) and drains immediately when hasMore. */
async function poll(): Promise<void> {
  let cursor: string | null = null;
  for (;;) {
    const res = await post('events/poll', { name: EVENT, arguments: args, cursor });
    const body = (await res.json()) as { result?: { events: Occurrence[]; cursor: string; hasMore: boolean; nextPollMs: number; truncated: boolean }; error?: { message: string } };
    if (!body.result) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
    const r = body.result;
    if (r.truncated) console.warn('events may have been skipped: read the approval state again');
    for (const o of r.events) {
      report(o);
      if (settled(o) && approvalId) return;
    }
    cursor = r.cursor;
    if (!r.hasMore) await new Promise((done) => setTimeout(done, Math.max(1_000, r.nextPollMs)));
  }
}

/** Stream: one long POST answered with SSE (active, event, heartbeat, terminated). */
async function stream(): Promise<void> {
  const ac = new AbortController();
  const res = await post('events/stream', { name: EVENT, arguments: args, cursor: null }, ac.signal);
  if (!res.headers.get('content-type')?.includes('text/event-stream')) {
    const body = (await res.json()) as { error?: { message: string } };
    throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  }
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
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
      const m = JSON.parse(data) as { method?: string; params?: Record<string, unknown> };
      if (m.method === 'notifications/events/active') console.log(`subscribed (heartbeat every ${String(m.params?.heartbeatMs)} ms)`);
      if (m.method === 'notifications/events/terminated') throw new Error(`terminated: ${JSON.stringify(m.params?.error)}`);
      if (m.method === 'notifications/events/event') {
        const o = m.params as unknown as Occurrence;
        report(o);
        if (settled(o) && approvalId) {
          ac.abort();
          return;
        }
      }
    }
  }
}

console.log(`waiting for ${approvalId ?? 'any approval'} by ${mode}...`);
await (mode === 'stream' ? stream() : poll()).catch((err: unknown) => {
  if ((err as Error).name !== 'AbortError') throw err;
});
