/** Raw 2026-07-28 JSON-RPC requests for the events extension (ADR-032): the SDK client does not know these methods. */
export interface RpcOptions {
  path?: string;
  /** `Mcp-Name` header; defaults to `params.name`, `null` omits it. */
  mcpName?: string | null;
  id?: number | string;
  signal?: AbortSignal;
}

export function envelope(): Record<string, unknown> {
  return {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'events-test', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/events': {} } },
  };
}

export function rpcRequest(base: string, token: string, method: string, params: Record<string, unknown> = {}, opts: RpcOptions = {}): Promise<Response> {
  const name = opts.mcpName === undefined ? (typeof params.name === 'string' ? params.name : undefined) : opts.mcpName;
  return fetch(`${base}${opts.path ?? '/mcp'}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(name ? { 'mcp-name': name } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: opts.id ?? 1, method, params: { ...params, _meta: envelope() } }),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
}

export interface RpcReply<T = Record<string, unknown>> {
  status: number;
  result?: T;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

export async function rpc<T = Record<string, unknown>>(base: string, token: string, method: string, params: Record<string, unknown> = {}, opts: RpcOptions = {}): Promise<RpcReply<T>> {
  const res = await rpcRequest(base, token, method, params, opts);
  const body = (await res.json()) as { result?: T; error?: RpcReply['error'] };
  return { status: res.status, ...(body.result ? { result: body.result } : {}), ...(body.error ? { error: body.error } : {}) };
}

/** Reads SSE `data:` frames as JSON messages until `until` returns true or the stream ends. */
export async function readSse(res: Response, until: (messages: Array<Record<string, unknown>>) => boolean, timeoutMs = 10_000): Promise<Array<Record<string, unknown>>> {
  const messages: Array<Record<string, unknown>> = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  try {
    while (!until(messages)) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`SSE timeout; got ${JSON.stringify(messages.map((m) => m.method ?? 'result'))}`);
      const chunk = await Promise.race([reader.read(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE read timeout')), left))]);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const data = frame
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('');
        if (data) messages.push(JSON.parse(data) as Record<string, unknown>);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return messages;
}
