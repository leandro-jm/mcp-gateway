import { expect, test, type APIRequestContext } from '@playwright/test';

const TOOL = 'rh_colaboradores_list';

async function adminApi(request: APIRequestContext) {
  const login = await request.post('/admin/v1/auth/login', { data: { username: 'admin', password: 'admin' } });
  expect(login.ok()).toBeTruthy();
  const { token } = (await login.json()) as { token: string };
  const headers = { authorization: `Bearer ${token}`, 'x-tenant': 'dev' };
  return {
    get: (url: string) => request.get(`/admin/v1${url}`, { headers }),
    post: (url: string, data: unknown = {}) => request.post(`/admin/v1${url}`, { headers, data }),
    del: (url: string) => request.delete(`/admin/v1${url}`, { headers }),
  };
}

/**
 * F21.6 acceptance (ADR-031): a call held by a `require_approval` rule shows up for the person the
 * agent acts for, who reviews the real arguments and approves it from the link the agent got.
 */
test('the requester reviews and approves a held call from its link', async ({ page, request }) => {
  const api = await adminApi(request);
  const tools = (await (await api.get(`/tools?q=${TOOL}&limit=50`)).json()) as { items: Array<{ id: string; name: string; state: string }> };
  const tool = tools.items.find((t) => t.name === TOOL);
  test.skip(!tool, `${TOOL} is not in the dev tenant (run the crawler on the fake upstream first)`);
  if (tool!.state !== 'enabled') expect((await api.post(`/tools/${tool!.id}/enable`)).ok()).toBeTruthy();

  const rules: string[] = [];
  for (const body of [
    { subjectType: 'user', subject: 'agente', effect: 'allow', toolPattern: TOOL, description: 'e2e approvals' },
    { subjectType: 'user', subject: 'agente', effect: 'require_approval', toolPattern: TOOL, description: 'e2e approvals' },
  ]) {
    const r = await api.post('/policies', body);
    expect(r.status()).toBe(201);
    rules.push(((await r.json()) as { id: string }).id);
  }
  try {
    // the admin simulates the agent: not the requester, so the call is held
    const size = Date.now() % 50 + 1;
    const play = await api.post('/playground/call', { tool: TOOL, arguments: { size }, subject: { sub: 'agente', roles: ['agent'] } });
    const result = (await play.json()) as { result: { content: Array<{ text: string }> } };
    const held = JSON.parse(result.result.content[0]!.text) as { error: string; details: { approvalId: string; url: string } };
    expect(held.error).toBe('APPROVAL_REQUIRED');
    const path = new URL(held.details.url).pathname;
    expect(path).toBe(`/approvals/${held.details.approvalId}`);

    // the requester opens the link, signs in and lands on the request
    await page.goto(path);
    await page.locator('#username').fill('agente');
    await page.locator('#password').fill('agente');
    await page.locator('#login').click();
    const drawer = page.getByRole('dialog', { name: 'Approval request' });
    await expect(drawer).toContainText(TOOL);
    await expect(drawer).toContainText(`"size": ${size}`);
    await expect(page.getByRole('link', { name: /Approvals/ }).locator('.count')).toBeVisible();

    await drawer.getByLabel('Note (optional)').fill('checked in e2e');
    await drawer.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText(/^Approved\. The agent can now repeat/)).toBeVisible();
    await expect(drawer.getByText('Approved', { exact: true })).toBeVisible();
    await expect(drawer).toContainText('Decided by agente');
    await expect(drawer.getByRole('button', { name: 'Approve' })).toHaveCount(0);

    // the list keeps it under "My requests"
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'My requests' }).click();
    await page.getByRole('combobox', { name: 'Status' }).selectOption('approved');
    await expect(page.getByRole('row', { name: new RegExp(TOOL) }).first()).toBeVisible();
  } finally {
    for (const id of rules) await api.del(`/policies/${id}`);
  }
});
