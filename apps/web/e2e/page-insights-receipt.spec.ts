import { expect, test } from '@playwright/test';
import { signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageInsights, PageView } from '@/lib/types';
test('exact current UTC page insights and committed lost native recount require fresh review without replay', async ({
  page,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit');
  const brand = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
    name: 'Synthetic insights receipt',
    slug: `${account.handle}-insights`,
    category: 'Education',
  });
  const route = `/api/v1/pages/${brand.id}/insights?days=7`,
    href = `/pages/${brand.id}/insights?days=7`;
  const native = await apiAs<PageInsights>(token, 'GET', route);
  expect(native).toMatchObject({
    pageId: brand.id,
    followerCount: 0,
    followersGained: 0,
    netGrowthOnly: true,
  });
  expect(native.series).toHaveLength(7);
  await signIn(page, account);
  await page.goto(href);
  const main = page.locator('main#main'),
    chart = main.locator('section[aria-labelledby="growth-heading"]'),
    action = main.getByRole('button', { name: 'Recount followers', exact: true });
  await expect(chart).toBeVisible();
  await expect(action).toBeEnabled();
  await action.click();
  await expect(
    main.getByText('The follower count was already correct.', { exact: true }),
  ).toBeVisible();
  await expect(chart).toHaveCount(0);
  const read = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.url().endsWith(href) && r.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current insights', exact: true }).click();
  await read;
  await expect(chart).toBeVisible();
  await expect(action).toBeEnabled();
  let writes = 0;
  await page.route(
    (url) => url.pathname === `/pages/${brand.id}/insights` && url.searchParams.get('days') === '7',
    async (intercepted) => {
      if (intercepted.request().method() !== 'POST') {
        await intercepted.continue();
        return;
      }
      writes++;
      const response = await intercepted.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await intercepted.abort('failed');
    },
  );
  await action.click();
  await expect(
    main.getByText(
      'We couldn’t confirm this recount. Review the current insights before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(chart).toHaveCount(0);
  await expect(action).toHaveCount(0);
  expect(writes).toBe(1);
  expect(await apiAs<PageInsights>(token, 'GET', route)).toMatchObject({
    pageId: brand.id,
    followerCount: 0,
    followersGained: 0,
    netGrowthOnly: true,
  });
  const reviewed = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.url().endsWith(href) && r.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current insights', exact: true }).click();
  await reviewed;
  await expect(chart).toBeVisible();
  expect(writes).toBe(1);
});
