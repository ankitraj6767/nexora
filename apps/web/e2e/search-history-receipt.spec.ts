import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { tokenFor } from './helpers/graph';

type Recent = { query: string; searchedAt: string };
test('current own recent search clear retires private history on lost receipt, reviews actual fresh state and never clears another account', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic search histories',
  );
  const owner = await createVerifiedAccount('searchhistowner');
  const other = await createVerifiedAccount('searchhistother');
  const token = await tokenFor(owner),
    otherToken = await tokenFor(other);
  const ownQuery = 'history-' + owner.handle.toLowerCase(),
    otherQuery = 'history-' + other.handle.toLowerCase();
  const recent = (actor: string) => apiAs<Recent[]>(actor, 'GET', '/api/v1/search/recent');
  const search = (actor: string, query: string) =>
    apiAs(actor, 'GET', '/api/v1/search?q=' + encodeURIComponent(query) + '&limit=10');
  await search(token, ownQuery);
  await search(otherToken, otherQuery);
  await eventually(async () => (await recent(token)).some((row) => row.query === ownQuery));
  await eventually(async () => (await recent(otherToken)).some((row) => row.query === otherQuery));
  expect((await recent(token)).some((row) => row.query === otherQuery)).toBe(false);
  const path = '/search?from=onboarding-people';
  await signIn(page, owner);
  await page.goto(path);
  const main = page.locator('main#main');
  const history = main.getByRole('region', { name: 'Recent searches', exact: true });
  await expect(history.getByText(ownQuery, { exact: true })).toBeVisible();
  await expect(history.getByText(otherQuery, { exact: true })).toHaveCount(0);
  const start = history.getByRole('button', { name: 'Clear history', exact: true });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(
    history.getByText('Clear your recent searches? This cannot be undone.', { exact: true }),
  ).toBeVisible();
  let writes = 0;
  await page.route(
    (url) => url.pathname === '/search' && url.searchParams.get('from') === 'onboarding-people',
    async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    },
  );
  await history.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(history.getByRole('alert')).toContainText(
    'We couldn’t confirm that your recent searches were cleared. Review them before trying again.',
  );
  await expect(history.getByText(ownQuery, { exact: true })).toHaveCount(0);
  await expect(history.getByRole('button', { name: 'Clear history', exact: true })).toHaveCount(0);
  await expect(history.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
  expect(await recent(token)).toEqual([]);
  expect((await recent(otherToken)).some((row) => row.query === otherQuery)).toBe(true);
  expect(writes).toBe(1);
  const review = history.getByRole('link', { name: 'Review current search history', exact: true });
  await expect(review).toHaveAttribute('href', path);
  const navigation = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === '/search' &&
      new URL(response.url()).searchParams.get('from') === 'onboarding-people' &&
      response.status() === 200,
  );
  await review.click();
  await navigation;
  await expect(page).toHaveURL(/\/search\?from=onboarding-people$/);
  await expect(history.getByText('No recent searches.', { exact: true })).toBeVisible();
  await expect(history.getByText(ownQuery, { exact: true })).toHaveCount(0);
  await expect(history.getByText(otherQuery, { exact: true })).toHaveCount(0);
  expect(writes).toBe(1);
});
