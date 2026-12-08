import { expect, test, type APIRequestContext } from '@playwright/test';

const TOOL = 'rh_colaboradores_list';
const EVENT = 'gateway_approval_updated';

async function login(request: APIRequestContext, username: string): Promise<string> {
  const res = await request.post('/admin/v1/auth/login', { data: { username, password: username } });
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { token: string }).token;
}

/** `events/poll` as a 2026-07-28 client that declared the events extension (ADR-032). */
async function poll(request: APIRequestContext, token: string, approvalId: string, cursor: string | null) {
  const res = await request.post('/mcp', {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'events/poll',
      'mcp-name': EVENT,
    },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'events/poll',
      params: {
        name: EVENT,
        arguments: { approvalId },
        cursor,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'e2e-events', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/events': {} } },
        },
      },
    },
  });
  const body = (await res.json()) as { result?: { events: Array<{ eventId: string; data: { status: string } }>; cursor: string }; error?: unknown };
  expect(body.error).toBeUndefined();
  return body.result!;
}

/**
 * F22.7 acceptance (ADR-032): with events on, the agent waiting on an approval learns about the
 * decision from `gateway_approval_updated` as soon as the requester approves it in the Admin UI.
 */
test('the agent receives the approval event when the requester approves in the Admin UI', async ({ page, browser, request }) => {
  const admin = await login(request, 'admin');
  const headers = { authorization: `Bearer ${admin}`, 'x-tenant': 'dev' };
  const api = {
    get: (url: string) => request.get(`/admin/v1${url}`, { headers }),
    post: (url: string, data: unknown = {}) => request.post(`/admin/v1${url}`, { headers, data }),
    put: (url: string, data: unknown) => request.put(`/admin/v1${url}`, { headers, data }),
    del: (url: string) => request.delete(`/admin/v1${url}`, { headers }),
  };
  const tools = (await (await api.get(`/tools?q=${TOOL}&limit=50`)).json()) as { items: Array<{ id: string; name: string; state: string }> };
  const tool = tools.items.find((t) => t.name === TOOL);
  test.skip(!tool, `${TOOL} is not in the dev tenant (run the crawler on the fake upstream first)`);
  if (tool!.state !== 'enabled') expect((await api.post(`/tools/${tool!.id}/enable`)).ok()).toBeTruthy();

  const before = await (await api.get('/settings/events')).json();
  const rules: string[] = [];
  try {
    // Settings → Events: turn the extension on from the UI
    await page.goto('/settings');
    await page.locator('#username').fill('admin');
    await page.locator('#password').fill('admin');
    await page.locator('#login').click();
    await page.getByRole('tab', { name: 'Events' }).click();
    const panel = page.getByTestId('events-settings');
    await panel.getByLabel('Publish MCP events for this tenant').check();
    await panel.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => ((await (await api.get('/settings/events')).json()) as { enabled: boolean }).enabled).toBe(true);

    for (const body of [
      { subjectType: 'user', subject: 'agente', effect: 'allow', toolPattern: TOOL, description: 'e2e approval events' },
      { subjectType: 'user', subject: 'agente', effect: 'require_approval', toolPattern: TOOL, description: 'e2e approval events' },
    ]) {
      const r = await api.post('/policies', body);
      expect(r.status()).toBe(201);
      rules.push(((await r.json()) as { id: string }).id);
    }
    const size = (Date.now() % 50) + 1;
    const play = await api.post('/playground/call', { tool: TOOL, arguments: { size }, subject: { sub: 'agente', roles: ['agent'] } });
    const held = JSON.parse(((await play.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as { details: { approvalId: string } };
    const approvalId = held.details.approvalId;

    // the agent starts waiting before the decision
    const agent = await login(request, 'agente');
    const start = await poll(request, agent, approvalId, null);
    expect(start.events).toEqual([]);

    // the requester approves it in the UI, in a session of their own
    const requester = await browser.newPage();
    await requester.goto(`/approvals/${approvalId}`);
    await requester.locator('#username').fill('agente');
    await requester.locator('#password').fill('agente');
    await requester.locator('#login').click();
    const drawer = requester.getByRole('dialog', { name: 'Approval request' });
    await drawer.getByRole('button', { name: 'Approve' }).click();
    await expect(drawer.getByText('Approved', { exact: true })).toBeVisible();

    // the event reaches the agent within a few polls
    await expect
      .poll(async () => (await poll(request, agent, approvalId, start.cursor)).events.map((e) => e.eventId), { timeout: 15_000, intervals: [1_000] })
      .toEqual([`${approvalId}:approved`]);
  } finally {
    for (const id of rules) await api.del(`/policies/${id}`);
    await api.put('/settings/events', before);
  }
});
