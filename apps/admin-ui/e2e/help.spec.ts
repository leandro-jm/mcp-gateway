import { expect, test, type Page } from '@playwright/test';

const ROUTES = [
  '/onboarding',
  '/tools',
  '/sources',
  '/servers',
  '/playground',
  '/composer',
  '/policies',
  '/approvals',
  '/pii',
  '/projections',
  '/drift',
  '/observability',
  '/calls',
  '/sessions',
  '/agents',
  '/audit',
  '/users',
  '/tenants',
  '/tokens',
  '/settings',
];

async function login(page: Page, path: string) {
  await page.goto(path);
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill('admin');
  await page.locator('#login').click();
  // the session is stored once the shell renders; navigating earlier lands back on the login
  await expect(page.locator('.page-head')).toBeVisible();
}

/** Every page header has a (?) that opens a non-empty explanation and closes with Esc. */
test('every page explains itself through the help popover', async ({ page }) => {
  await login(page, '/onboarding');
  for (const route of ROUTES) {
    await page.goto(route);
    const button = page.locator('.page-head').getByRole('button', { name: /^Help: / });
    await button.click();
    const popover = page.locator('.help-pop');
    await expect(popover, route).toBeVisible();
    await expect(popover.locator('.help-pop-body'), route).not.toBeEmpty();
    await page.keyboard.press('Escape');
    await expect(popover, route).toHaveCount(0);
    await expect(button, route).toBeFocused();
  }
});

/** Esc inside a drawer closes the help first and the drawer only on the second press. */
test('drawer help closes before the drawer', async ({ page }) => {
  await login(page, '/policies');
  await page.getByRole('button', { name: 'New rule' }).click();
  const drawer = page.locator('aside.drawer');
  await drawer.getByRole('button', { name: /^Help: / }).click();
  await expect(page.locator('.help-pop')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('.help-pop')).toHaveCount(0);
  await expect(drawer).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
});

/** The help at the end of the Settings tabs follows the open tab. */
test('settings tab help follows the active tab', async ({ page }) => {
  await login(page, '/settings');
  const tabs = page.locator('.tabs');
  await tabs.getByRole('button', { name: 'Help: LLM' }).click();
  await expect(page.locator('.help-pop')).toContainText('/chat/completions');
  await page.keyboard.press('Escape');

  await tabs.getByRole('tab', { name: 'Observability' }).click();
  await tabs.getByRole('button', { name: 'Help: Observability' }).click();
  await expect(page.locator('.help-pop')).toContainText('report_outcome');
});
