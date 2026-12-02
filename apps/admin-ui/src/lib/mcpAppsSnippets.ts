/**
 * Templates for calling one tool from an MCP Apps host (ADR-021/022): the raw JSON-RPC sequence,
 * a Node backend that holds the token and relays the view's calls, and the browser side with
 * `@mcp-ui-kit/host` (React or the `<mcp-app-view>` web component).
 */

export const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui';
export const PROTOCOL_VERSION = '2026-07-28';
/** Resource of the generic view; map and diagram views announce their own URI in `_meta.ui.resourceUri`. */
export const DEFAULT_UI_RESOURCE = 'ui://mcp-gateway/view';

export interface McpAppsSnippetInput {
  publicUrl: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface McpAppsSnippets {
  endpoint: string;
  curl: string;
  backend: string;
  react: string;
  element: string;
}

/** Per-request envelope of the 2026-07-28 revision, declaring MCP Apps support. */
const envelope = {
  'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'my-host', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': { extensions: { [MCP_APPS_EXTENSION]: {} } },
};

/** Wraps a value in single quotes for a POSIX shell. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line, i) => (i === 0 || !line ? line : pad + line))
    .join('\n');
}

export function mcpAppsSnippets({ publicUrl, tool, args }: McpAppsSnippetInput): McpAppsSnippets {
  const endpoint = `${publicUrl.replace(/\/+$/, '')}/mcp`;
  const argsJson = JSON.stringify(args, null, 2);
  const rpc = (id: number, method: string, params: Record<string, unknown>) =>
    JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: envelope } });
  const curlCall = (comment: string, body: string, tail = '') =>
    [
      `# ${comment}`,
      `curl -s ${endpoint} \\`,
      `  -H "Authorization: Bearer $MCP_GATEWAY_TOKEN" \\`,
      `  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \\`,
      `  -H 'mcp-protocol-version: ${PROTOCOL_VERSION}' \\`,
      `  -d ${shellQuote(body)}${tail}`,
    ].join('\n');

  const curl = [
    curlCall(
      '1. tools/list: the descriptor carries _meta.ui.resourceUri when the tool has an active view',
      rpc(1, 'tools/list', {}),
      ` \\\n  | jq ${shellQuote(`.result.tools[] | select(.name == ${JSON.stringify(tool)}) | ._meta`)}`,
    ),
    curlCall('2. tools/call: the view payload travels in result._meta', rpc(2, 'tools/call', { name: tool, arguments: args })),
    curlCall(`3. resources/read: the view HTML (text/html;profile=mcp-app), rendered in a sandboxed iframe`, rpc(3, 'resources/read', { uri: DEFAULT_UI_RESOURCE })),
  ].join('\n\n');

  const backend = `// server.ts — npm i @modelcontextprotocol/client hono @hono/node-server @mcp-ui-kit/host
// Holds the gateway token: the browser never talks to the MCP server directly.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Hono } from 'hono';

const mcp = new Client(
  { name: 'my-host', version: '1.0.0' },
  {
    // declaring MCP Apps makes the gateway attach the views
    capabilities: { extensions: { '${MCP_APPS_EXTENSION}': {} } },
    versionNegotiation: { mode: { pin: '${PROTOCOL_VERSION}' } },
  },
);
await mcp.connect(
  new StreamableHTTPClientTransport(new URL('${endpoint}'), {
    requestInit: { headers: { authorization: \`Bearer \${process.env.MCP_GATEWAY_TOKEN}\` } },
  }),
);

const app = new Hono();

// Every POST spends the gateway token: accept only JSON from this app's own page
// (a cross-site form post cannot send application/json without a CORS preflight).
const APP_ORIGIN = 'http://localhost:3000'; // where your chat page is served
app.use('*', async (c, next) => {
  if (c.req.method === 'GET') return next();
  if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'expected application/json' }, 415);
  const origin = c.req.header('origin');
  if (origin && origin !== APP_ORIGIN) return c.json({ error: 'foreign origin' }, 403);
  await next();
});

// Descriptors with _meta.ui: the host needs them to enforce view visibility.
app.get('/api/tools', async (c) => c.json((await mcp.listTools()).tools));

// The call made in the Playground.
app.post('/api/run', async (c) => {
  const tools = (await mcp.listTools()).tools;
  const tool = tools.find((t) => t.name === ${JSON.stringify(tool)});
  const args = ${indent(argsJson, 2)};
  const result = await mcp.callTool({ name: ${JSON.stringify(tool)}, arguments: args });
  return c.json({ tool, args, result, tools });
});

// Relays for the view: they only reach the tools a view may call (MCP Apps visibility:
// "model"-only tools are not for views) and the ui:// views those tools announce.
type UiMeta = { resourceUri?: string; visibility?: string[] };
async function viewSurface() {
  const tools = (await mcp.listTools()).tools;
  const ui = (t: (typeof tools)[number]) => t._meta?.ui as UiMeta | undefined;
  const uris = tools.map((t) => ui(t)?.resourceUri).filter((uri): uri is string => !!uri?.startsWith('ui://'));
  return {
    tools: new Set(tools.filter((t) => ui(t)?.visibility?.includes('app') ?? true).map((t) => t.name)),
    resources: new Set(uris),
  };
}

// Form submits, actions and plan confirmations (_meta carries the confirm token).
app.post('/ui/call', async (c) => {
  const { name, arguments: args = {}, _meta } = await c.req.json();
  if (!(await viewSurface()).tools.has(name)) return c.json({ error: 'tool not available to views' }, 403);
  return c.json(await mcp.callTool({ name, arguments: args, ...(_meta ? { _meta } : {}) }));
});
app.post('/ui/resource', async (c) => {
  const { uri } = await c.req.json();
  if (!(await viewSurface()).resources.has(uri)) return c.json({ error: 'not a view of these tools' }, 403);
  return c.json(await mcp.readResource({ uri }));
});

// Loopback only: put a real login in front of it before exposing it.
serve({ fetch: app.fetch, port: 3000, hostname: '127.0.0.1' });

// The sandbox proxy MUST live on another origin than the chat page.
const sandboxHtml = readFileSync(createRequire(import.meta.url).resolve('@mcp-ui-kit/host/sandbox.html'), 'utf8');
const sandbox = new Hono().get('/sandbox.html', (c) => c.html(sandboxHtml));
serve({ fetch: sandbox.fetch, port: 3001, hostname: '127.0.0.1' });
`;

  const hostSetup = `const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

// One host per page. Views only reach the gateway through your backend relays.
const host = createMcpUiHost({
  sandboxUrl: 'http://localhost:3001/sandbox.html', // another origin
  callTool: (name, args, meta) => post('/ui/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) }),
  readResource: (uri) => post('/ui/resource', { uri }),
  onMessage: (text) => console.log('view says:', text), // send it to your chat
  theme: () => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  locale: () => navigator.language,
});`;

  const react = `// npm i @mcp-ui-kit/host react react-dom
import { createMcpUiHost } from '@mcp-ui-kit/host';
import { McpAppView } from '@mcp-ui-kit/host/react';
import { useEffect, useState } from 'react';

${hostSetup}

export function ToolCall() {
  const [call, setCall] = useState(null);
  useEffect(() => {
    void post('/api/run', {}).then(setCall); // ${tool}
  }, []);
  if (!call) return null;
  return (
    <McpAppView
      host={host}
      tool={call.tool}
      args={call.args}
      result={call.result}
      tools={call.tools}
      fallback={<pre>{JSON.stringify(call.result.structuredContent ?? call.result.content, null, 2)}</pre>}
    />
  );
}
`;

  const element = `<!-- Any framework (Vue, Angular, plain HTML): the <mcp-app-view> web component. Bundle the script (Vite or similar). -->
<mcp-app-view id="view"></mcp-app-view>

<script type="module">
  import { createMcpUiHost } from '@mcp-ui-kit/host';
  import '@mcp-ui-kit/host/element';

  ${indent(hostSetup, 2)}

  const el = document.getElementById('view');
  el.addEventListener('mcp-app-unavailable', () => (el.textContent = 'This tool has no active view.'));
  el.host = host;
  const { tool, args, result, tools } = await post('/api/run', {}); // ${tool}
  el.call = { tool, args, result, tools };
</script>
`;

  return { endpoint, curl, backend, react, element };
}
