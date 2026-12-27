import { expect, test } from '@playwright/test';
import { signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageView } from '@/lib/types';
test('native CTA clear and sparse page edit preserve concurrent contact, lost receipt freezes current draft', async ({
  page,
  context,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit');
  const brand = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
    name: 'Synthetic sparse page edit',
    slug: `${account.handle}-settings`,
    category: 'Education',
  });
  const route = `/api/v1/pages/${brand.id}`;
  await apiAs(token, 'PATCH', route, {
    contactAddress: 'Original address',
    contactPhone: '+91 1234567890',
    ctaType: 'LEARN_MORE',
    ctaUrl: 'https://example.invalid/learn',
  });
  await signIn(page, account);
  await page.goto(`/pages/${brand.id}/edit`);
  const main = page.locator('main#main'),
    name = main.getByLabel('Page name', { exact: true }),
    address = main.locator('input#contactAddress');
  const select = main.locator('select#ctaType');
  await expect(name).toBeEditable();
  await expect(select).toHaveValue('LEARN_MORE');
  await apiAs(token, 'PATCH', route, { contactAddress: 'Concurrent address preserved' });
  await select.selectOption('');
  const revised = 'Synthetic confirmed CTA clear';
  await name.fill(revised);
  await main.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(main.getByText('Saved.', { exact: false })).toBeVisible();
  const confirmed = await apiAs<PageView>(token, 'GET', route);
  expect(confirmed).toMatchObject({
    id: brand.id,
    name: revised,
    contactAddress: 'Concurrent address preserved',
    contactPhone: '+91 1234567890',
  });
  expect(confirmed.ctaType ?? null).toBeNull();
  expect(confirmed.ctaUrl ?? null).toBeNull();
  await expect(address).toHaveValue('Concurrent address preserved');
  const uncertain = 'Synthetic committed lost settings ' + Date.now();
  await name.fill(uncertain);
  let writes = 0;
  await page.route(`**/pages/${brand.id}/edit`, async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes(uncertain)
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const response = await intercepted.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await intercepted.abort('failed');
  });
  await main.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(
    main.getByText(
      'We couldn’t confirm this page settings change or the settings changed elsewhere. Your draft is still here. Review the current settings before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(name).toHaveValue(uncertain);
  await expect(main.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  expect(await apiAs<PageView>(token, 'GET', route)).toMatchObject({
    id: brand.id,
    name: uncertain,
    contactAddress: 'Concurrent address preserved',
  });
  expect(writes).toBe(1);
  const opened = context.waitForEvent('page');
  await main
    .getByRole('link', { name: 'Review current page settings (opens in a new tab)', exact: true })
    .click();
  const review = await opened;
  await expect(review.locator('main#main').getByLabel('Page name', { exact: true })).toHaveValue(
    uncertain,
  );
  await review.close();
  expect(writes).toBe(1);
});
