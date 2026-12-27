import { expect, test } from '@playwright/test';
import { signIn, createVerifiedAccount } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { Page, PageView } from '@/lib/types';
test('exact draft creation and committed lost draft review through current managed tray, no publication or replay', async ({
  page,
  context,
  browser,
}) => {
  test.skip(
    !usesDisposablePageAuthorFixture(),
    'Requires exact isolated hosted page creation fixture',
  );
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit'),
    ownerId = await userIdFor(token);
  const mine = () => apiAs<Page<PageView>>(token, 'GET', '/api/v1/pages/mine?limit=50');
  const read = await mine();
  expect(read.items).toHaveLength(0);
  await signIn(page, account);
  await page.goto('/pages/new');
  const main = page.locator('main#main');
  const name = main.getByLabel('Page name', { exact: true }),
    slug = main.getByLabel('Address', { exact: true }),
    category = main.getByLabel('Category', { exact: true }),
    description = main.getByLabel('Description (optional)');
  const firstName = 'Synthetic confirmed draft ' + Date.now(),
    firstSlug = account.handle + '-first';
  await expect(name).toBeEditable();
  await name.fill(firstName);
  await slug.fill(firstSlug);
  await category.fill('Education');
  await description.fill('Synthetic description');
  await main.getByRole('button', { name: 'Create page', exact: true }).click();
  await expect(page).toHaveURL(/\/pages\/[0-9a-f-]{36}$/i);
  const first = (await mine()).items.find((item) => item.slug === firstSlug);
  expect(first).toMatchObject({
    ownerUserId: ownerId,
    viewerRole: 'ADMIN',
    state: 'DRAFT',
    viewerFollows: false,
    followerCount: 0,
    name: firstName,
    description: 'Synthetic description',
  });
  if (!first?.id) throw Error('Expected exact native draft receipt');
  await expect(page).toHaveURL(new RegExp(`/pages/${first.id}$`));
  await expect(
    page.locator('main#main').getByRole('heading', { name: firstName, exact: true }),
  ).toBeVisible();
  await page.goto('/pages/new');
  await expect(name).toBeEditable();
  const lostName = 'Synthetic committed lost draft ' + Date.now(),
    lostSlug = account.handle + '-lost';
  await name.fill(lostName);
  await slug.fill(lostSlug);
  await category.fill('Education');
  await description.fill('Lost receipt draft retained');
  let writes = 0;
  await page.route('**/pages/new', async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes(lostSlug)
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const result = await intercepted.fetch({ maxRedirects: 0 });
    expect(result.status()).toBe(200);
    await intercepted.abort('failed');
  });
  const submit = main.getByRole('button', { name: 'Create page', exact: true });
  await submit.click();
  await expect(
    main.getByText(
      'We couldn’t confirm whether your draft page was created. Your details are still here. Review the managed pages before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(name).toHaveValue(lostName);
  await expect(slug).toHaveValue(lostSlug);
  await expect(category).toHaveValue('Education');
  await expect(description).toHaveValue('Lost receipt draft retained');
  await expect(submit).toBeDisabled();
  const current = (await mine()).items.filter((item) => item.slug === lostSlug);
  expect(current).toHaveLength(1);
  expect(current[0]).toMatchObject({
    ownerUserId: ownerId,
    viewerRole: 'ADMIN',
    state: 'DRAFT',
    name: lostName,
  });
  expect(writes).toBe(1);
  const opened = context.waitForEvent('page');
  await main
    .getByRole('link', { name: 'Review your managed pages (opens in a new tab)', exact: true })
    .click();
  const review = await opened;
  const tray = review.locator('main#main');
  await expect(tray.getByRole('heading', { name: 'Pages you manage', exact: true })).toBeVisible();
  await expect(tray.getByText(lostName, { exact: true })).toBeVisible();
  await expect(tray.getByText(firstName, { exact: true })).toBeVisible();
  await review.close();
  expect(writes).toBe(1);
  const other = await createVerifiedAccount('e2epagedraftother'),
    otherToken = await tokenFor(other);
  const otherMine = await apiAs<Page<PageView>>(otherToken, 'GET', '/api/v1/pages/mine?limit=50');
  expect(otherMine.items.some((item) => item.id === current[0]?.id)).toBe(false);
  const otherContext = await browser.newContext();
  try {
    const op = await otherContext.newPage();
    await signIn(op, other);
    await op.goto('/pages/managed');
    await expect(op.locator('main#main').getByText(lostName, { exact: true })).toHaveCount(0);
  } finally {
    await otherContext.close();
  }
});
