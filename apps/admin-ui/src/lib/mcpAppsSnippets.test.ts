import { describe, expect, it } from 'vitest';
import { MCP_APPS_EXTENSION, mcpAppsSnippets, shellQuote } from './mcpAppsSnippets';

const input = { publicUrl: 'https://gw.example.com/', tool: 'hr_get_employee', args: { id: 7, note: "it's" } };

/** Undoes shellQuote: the body a POSIX shell would hand to curl. */
const unquote = (quoted: string) => quoted.slice(1, -1).replace(/'\\''/g, "'");

describe('mcpAppsSnippets', () => {
  const sn = mcpAppsSnippets(input);

  it('targets the native /mcp surface without a trailing slash', () => {
    expect(sn.endpoint).toBe('https://gw.example.com/mcp');
    expect(sn.curl).toContain('curl -s https://gw.example.com/mcp ');
    expect(sn.backend).toContain("new URL('https://gw.example.com/mcp')");
  });

  it('declares the MCP Apps extension in the curl and backend templates', () => {
    expect(sn.curl).toContain(MCP_APPS_EXTENSION);
    expect(sn.backend).toContain(MCP_APPS_EXTENSION);
  });

  it('embeds the tool and arguments as valid JSON in the curl tools/call body', () => {
    const bodies = [...sn.curl.matchAll(/-d ('(?:[^']|'\\'')*')/g)].map((m) => JSON.parse(unquote(m[1]!)));
    expect(bodies.map((b) => b.method)).toEqual(['tools/list', 'tools/call', 'resources/read']);
    expect(bodies[1].params).toMatchObject({ name: 'hr_get_employee', arguments: { id: 7, note: "it's" } });
    expect(bodies[1].params._meta['io.modelcontextprotocol/clientCapabilities']).toEqual({ extensions: { [MCP_APPS_EXTENSION]: {} } });
  });

  it('uses the tool and arguments in the backend and names the tool in the browser templates', () => {
    expect(sn.backend).toContain('name: "hr_get_employee"');
    expect(sn.backend).toContain('"note": "it\'s"');
    expect(sn.react).toContain('hr_get_employee');
    expect(sn.element).toContain('hr_get_employee');
  });

  it('never embeds a real token', () => {
    for (const code of Object.values(sn)) expect(code).not.toMatch(/mgw_/);
  });
});

describe('shellQuote', () => {
  it('escapes single quotes', () => {
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  });
});
