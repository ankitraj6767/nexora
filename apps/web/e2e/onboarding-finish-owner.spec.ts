import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

test('lost Finish receipt reconciles exact completed guide without repeating mutation or cookie revalidation', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2efinishowner');
  const token = await tokenFor(account);
  await signIn(page, account);
  await page.goto('/onboarding/done');
  const main = page.locator('main#main');
  let calls = 0,
    status = 0,
    actionRevalidated: string | undefined;
  await page.route(
    (url) => url.pathname === '/onboarding/done',
    async (route) => {
      const request = route.request();
      if (request.method() !== 'POST' || !request.headers()['next-action']) {
        await route.continue();
        return;
      }
      calls++;
      if (calls === 1) {
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        status = response.status();
        actionRevalidated = response.headers()['x-action-revalidated'];
        await response.dispose();
      }
      await route.abort('failed');
    },
  );
  await main.getByRole('button', { name: 'Go to your feed', exact: true }).click();
  await expect(main.getByRole('link', { name: 'Review setup' })).toBeVisible();
  expect(status).toBe(200);
  // No finish telemetry cookie mutation may retire the confirmed receipt's Flight tree.
  if (actionRevalidated) expect(JSON.parse(actionRevalidated)).toEqual([[], 0, 0]);
  const view = await apiAs<{ state: string; currentStep: number }>(
    token,
    'GET',
    '/api/v1/users/me/onboarding',
  );
  expect(view.state).toBe('COMPLETED');
  expect(view.currentStep).toBe(15);
  expect(calls).toBe(1);
  await main.getByRole('link', { name: 'Review setup' }).click();
  const feed = main.getByRole('link', { name: 'Go to your feed', exact: true });
  await expect(feed).toHaveAttribute('href', '/feed');
  await expect(main.getByRole('button', { name: 'Go to your feed', exact: true })).toHaveCount(0);
  await feed.click();
  await expect(page).toHaveURL(/\/feed$/);
  expect(calls).toBe(1);
});
