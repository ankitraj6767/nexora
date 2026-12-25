import { expect, test } from '@playwright/test';

test('a rejected synthetic access cookie reaches sign-in once and clears only this app', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Playwright requires a local app base URL');
  await page.context().addCookies([
    { name: 'nxcr_at', value: 'synthetic-invalid-access', url: baseURL, httpOnly: true },
    { name: 'nxs_at', value: 'unrelated-sibling-fixture', url: baseURL, httpOnly: true },
  ]);
  await page.goto('/content');
  await expect(page).toHaveURL(
    (url) => url.pathname === '/login' && url.searchParams.get('expired') === '1',
  );
  await expect(page.getByText('Your session ended. Sign in again to continue.')).toBeVisible();
  await expect(page.getByRole('heading', { name: /sign[- ]in/i })).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.some((cookie) => cookie.name === 'nxcr_at')).toBe(false);
  expect(cookies.some((cookie) => cookie.name === 'nxcr_rt')).toBe(false);
  expect(cookies.some((cookie) => cookie.name === 'nxs_at')).toBe(true);
});
