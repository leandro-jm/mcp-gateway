import { META_KEYS, type ToolViews } from '@mcp-ui-kit/view-spec';
import { viewHtml } from '@mcp-ui-kit/views';
import { describe, expect, it } from 'vitest';
import type { CallContext } from '../src/proxy/executor';
import { clientHasUi, confirmBinding, ConfirmTokens, descriptorUiMeta, fieldErrors, resultUiMeta, tileHost, uiRequestOf } from '../src/proxy/ui';
import type { RegistrySnapshot } from '../src/registry/snapshot';

const table: ToolViews = { version: 1, result: { kind: 'table', data: 'items', columns: [{ field: 'nome' }] } };
const map: ToolViews = { version: 1, result: { kind: 'map', data: '', lat: 'lat', lng: 'lng' } };

const ctx = (sub = 'user-1', tenantId = 't1') => ({ tenantId, principal: { sub } }) as unknown as CallContext;
const snapshot = (theme?: RegistrySnapshot['theme']) => ({ theme }) as unknown as RegistrySnapshot;

describe('generative UI helpers (ADR-022)', () => {
  it('decides who gets UI: 2025 clients and 2026 clients that declared MCP Apps', () => {
    expect(clientHasUi(undefined)).toBe(false);
    expect(clientHasUi({ era: 'legacy', extensions: [] })).toBe(true);
    expect(clientHasUi({ era: 'modern', extensions: [] })).toBe(false);
    expect(clientHasUi({ era: 'modern', extensions: ['io.modelcontextprotocol/ui'] })).toBe(true);
  });

  it('points tools to the right generic MCP App', () => {
    expect(descriptorUiMeta(table)).toEqual({ ui: { resourceUri: 'ui://mcp-gateway/view' }, 'openai/outputTemplate': 'ui://mcp-gateway/view' });
    expect(descriptorUiMeta(map)).toMatchObject({ ui: { resourceUri: 'ui://mcp-gateway/map' } });
  });

  it('adds the basemap only to map views and the theme only when set', () => {
    const s = snapshot({ tokens: { radius: 4 }, tileUrl: 'https://tiles.example.com/{z}/{x}/{y}.png', tileAttribution: '© OSM' });
    expect(resultUiMeta(s, { views: map, phase: 'result' })[META_KEYS.views]).toMatchObject({ mapTiles: { url: 'https://tiles.example.com/{z}/{x}/{y}.png', attribution: '© OSM' } });
    expect(resultUiMeta(s, { views: table, phase: 'result' })[META_KEYS.views]).not.toHaveProperty('mapTiles');
    expect(resultUiMeta(snapshot(null), { views: table, phase: 'result' })).not.toHaveProperty(META_KEYS.theme);
    expect(tileHost(s)).toBe('https://tiles.example.com');
    expect(tileHost(snapshot({ tokens: {}, tileUrl: 'http://insecure.example/{z}/{x}/{y}', tileAttribution: null }))).toBeUndefined();
  });

  it('reads UI hints from request _meta, ignoring anything else', () => {
    expect(uiRequestOf({ [META_KEYS.confirm]: 'tok', [META_KEYS.origin]: 'app' })).toEqual({ confirmToken: 'tok', origin: 'app' });
    expect(uiRequestOf({ [META_KEYS.origin]: 'model' })).toBeUndefined();
    expect(uiRequestOf({ traceparent: 'x' })).toBeUndefined();
    expect(uiRequestOf({ [META_KEYS.confirm]: 'x'.repeat(600) })).toEqual({});
  });

  it('maps validator details to localized field errors', () => {
    const details = [
      { path: '/', message: "must have required property 'data_hora'" },
      { path: '/tipo', message: 'must be equal to one of the allowed values' },
      { path: '/', message: 'must NOT have additional properties', field: 'extra' },
    ];
    expect(fieldErrors(details, 'pt-BR')).toEqual({ data_hora: 'Campo obrigatório.', tipo: 'Valor inválido.', extra: 'Valor inválido.' });
    expect(fieldErrors(undefined, 'en')).toEqual({});
  });

  it('confirmation tokens: bound to tenant, subject, client, tool and arguments, single use', async () => {
    const tokens = new ConfirmTokens(async (t) => Buffer.from(`key-${t}`));
    const plan: ToolViews = { version: 1, input: { kind: 'plan', tool: 'rh_delete', steps: [{ title: 'x', effect: 'write' }], fields: { type: 'object', properties: { motivo: { type: 'string' } } } } } as ToolViews;
    const bound = confirmBinding(plan, { id: 'a' });
    const tok = await tokens.issue(ctx(), 'rh_delete', bound);
    expect(await tokens.consume(ctx('user-2'), 'rh_delete', bound, tok)).toBe(false);
    expect(await tokens.consume(ctx('user-1', 't2'), 'rh_delete', bound, tok)).toBe(false);
    expect(await tokens.consume({ ...ctx(), principal: { sub: 'user-1', clientId: 'other-app' } } as unknown as CallContext, 'rh_delete', bound, tok)).toBe(false);
    expect(await tokens.consume(ctx(), 'rh_other', bound, tok)).toBe(false);
    expect(await tokens.consume(ctx(), 'rh_delete', confirmBinding(plan, { id: 'b' }), tok)).toBe(false);
    expect(await tokens.consume(ctx(), 'rh_delete', bound, `${tok}x`)).toBe(false);
    expect(await tokens.consume(ctx(), 'rh_delete', bound, 'garbage')).toBe(false);
    // the plan's own fields are filled in by the human on confirmation
    expect(await tokens.consume(ctx(), 'rh_delete', confirmBinding(plan, { id: 'a', motivo: 'duplicada' }), tok)).toBe(true);
    expect(await tokens.consume(ctx(), 'rh_delete', bound, tok)).toBe(false);
  });

  /**
   * Security review 2026-12 (finding pending in @mcp-ui-kit): the map MCP App binds the marker
   * tooltip to the label read from the tool result, as a string, and Leaflet writes string
   * tooltips with `innerHTML`. A record whose label field holds `<img src=x onerror=…>` runs script
   * in the view on hover. Remove `.fails` once the kit passes a text node (or escapes the label).
   */
  it.fails('the map view never renders data labels as HTML', () => {
    const html = viewHtml('map');
    expect(html).toMatch(/typeof t==`string`\)e\.innerHTML=t/); // Leaflet's string sink in the bundle
    expect(html).not.toMatch(/bindTooltip\(\w+\.label\)/);
  });
});
