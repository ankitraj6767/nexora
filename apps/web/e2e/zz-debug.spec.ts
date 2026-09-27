import { test } from '@playwright/test';
import { createVerifiedAccount, clearRateLimits } from './helpers/account';

test('debug feed crash', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}\n${error.stack ?? ''}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  const account = await createVerifiedAccount('e2edbg');
  clearRateLimits();
  await page.goto('/login');
  await page.getByLabel('Email or username', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/feed');
  await page.waitForTimeout(5000);
  console.log('URL', page.url());
  console.log('ERRORS\n' + errors.join('\n---\n'));
});
