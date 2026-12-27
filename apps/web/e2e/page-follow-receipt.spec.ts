import { expect, test } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageView } from '@/lib/types';
test('page follow exact authoritative count; committed lost unfollow requires independent review without replay', async ({
  page,
  context,
}) => {
  test.skip(
    !usesDisposablePageAuthorFixture(),
    'Requires exact isolated hosted authorized page fixture',
  );
  test.slow();
  const { account: author, token: ownerToken } = await createVerifiedPageAuthor('e2epageedit');
  const brand = await apiAs<PageView>(ownerToken, 'POST', '/api/v1/pages', {
    name: 'Synthetic follow receipt page',
    slug: `${author.handle}-follow`,
    category: 'Education',
  });
  await apiAs(ownerToken, 'POST', `/api/v1/pages/${brand.id}/state`, { state: 'PUBLISHED' });
  const member = await createVerifiedAccount('e2epagefollow'),
    token = await tokenFor(member);
  const read = () => apiAs<PageView>(token, 'GET', `/api/v1/pages/${brand.id}`);
  expect(await read()).toMatchObject({ id: brand.id, viewerFollows: false, followerCount: 0 });
  await signIn(page, member);
  await page.goto(`/pages/${brand.id}`);
  const main = page.locator('main#main');
  const follow = main.getByRole('button', { name: 'Follow', exact: true });
  await expect(follow).toBeEnabled();
  await follow.click();
  await expect(main.getByRole('button', { name: 'Following', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(main.getByText('1 follower', { exact: false })).toBeVisible();
  expect(await read()).toMatchObject({ id: brand.id, viewerFollows: true, followerCount: 1 });
  let writes = 0;
  await page.route(`**/pages/${brand.id}`, async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes(brand.id)
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const result = await intercepted.fetch({ maxRedirects: 0 });
    expect(result.status()).toBe(200);
    await intercepted.abort('failed');
  });
  await main.getByRole('button', { name: 'Following', exact: true }).click();
  await expect(
    main.getByText(
      'We couldn’t confirm your current follow status. Review the page before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(main.getByRole('button', { name: 'Follow', exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Following', exact: true })).toHaveCount(0);
  await expect(main.getByText('1 follower', { exact: false })).toHaveCount(0);
  expect(await read()).toMatchObject({ id: brand.id, viewerFollows: false, followerCount: 0 });
  expect(writes).toBe(1);
  const opened = context.waitForEvent('page');
  await main
    .getByRole('link', { name: 'Review the page (opens in a new tab)', exact: true })
    .click();
  const review = await opened;
  await expect(
    review.locator('main#main').getByRole('button', { name: 'Follow', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  await expect(
    review.locator('main#main').getByText('0 followers', { exact: false }),
  ).toBeVisible();
  await review.close();
  expect(writes).toBe(1);
});
