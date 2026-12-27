import { expect, test } from '@playwright/test';
import { API_URL, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageView } from '@/lib/types';
test('current admin publishes a draft explicitly, lost unpublish retires old state and requires fresh native review', async ({
  page,
  request,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit');
  const brand = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
    name: 'Synthetic publication receipt',
    slug: `${account.handle}-publication`,
    category: 'Education',
  });
  const route = `/api/v1/pages/${brand.id}`,
    href = `/pages/${brand.id}/publication`;
  expect(brand).toMatchObject({ state: 'DRAFT', canPublish: false });
  await signIn(page, account);
  await page.goto(`/pages/${brand.id}`);
  const main = page.locator('main#main');
  await main.getByRole('link', { name: 'Publication', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/pages/${brand.id}/publication$`));
  await expect(
    main.getByText('Draft — visible only to people with a role on this page.', { exact: true }),
  ).toBeVisible();
  const publish = main.getByRole('button', { name: 'Publish page', exact: true });
  await expect(publish).toBeEnabled();
  await publish.click();
  expect(await apiAs<PageView>(token, 'GET', route)).toMatchObject({
    state: 'DRAFT',
    canPublish: false,
  });
  expect(
    (await request.get(`${API_URL}${route}`, { headers: { 'X-Nexora-Platform': 'web' } })).status(),
  ).toBe(404);
  await main.getByRole('button', { name: 'Publish publicly', exact: true }).click();
  await expect(
    main.getByText('The page was published. Review its current publication state.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(await apiAs<PageView>(token, 'GET', route)).toMatchObject({
    state: 'PUBLISHED',
    canPublish: true,
  });
  expect(
    (await request.get(`${API_URL}${route}`, { headers: { 'X-Nexora-Platform': 'web' } })).status(),
  ).toBe(200);
  const read = page.waitForResponse(
    (r) =>
      r.request().isNavigationRequest() && new URL(r.url()).pathname === href && r.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current publication', exact: true }).click();
  await read;
  await expect(main.getByText('Published — publicly visible.', { exact: true })).toBeVisible();
  const unpublish = main.getByRole('button', { name: 'Unpublish page', exact: true });
  await expect(unpublish).toBeEnabled();
  await unpublish.click();
  let writes = 0;
  await page.route(`**${href}`, async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes('UNPUBLISHED')
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const response = await intercepted.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await intercepted.abort('failed');
  });
  await main.getByRole('button', { name: 'Confirm unpublishing', exact: true }).click();
  await expect(
    main.getByText(
      'We couldn’t confirm this publication change. Review the current state before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(unpublish).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Confirm unpublishing', exact: true })).toHaveCount(
    0,
  );
  expect(await apiAs<PageView>(token, 'GET', route)).toMatchObject({
    state: 'UNPUBLISHED',
    canPublish: false,
  });
  expect(
    (await request.get(`${API_URL}${route}`, { headers: { 'X-Nexora-Platform': 'web' } })).status(),
  ).toBe(404);
  expect(writes).toBe(1);
  const reviewed = page.waitForResponse(
    (r) =>
      r.request().isNavigationRequest() && new URL(r.url()).pathname === href && r.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current publication', exact: true }).click();
  await reviewed;
  await expect(
    main.getByText('Unpublished — visible only to people with a role on this page.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(writes).toBe(1);
});
