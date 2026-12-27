import { expect, test } from '@playwright/test';
import { API_URL, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageView } from '@/lib/types';
test('typed current page slug deletion exact native204 and committed lost receipt retire scope, no replay', async ({
  page,
  request,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit');
  const first = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
      name: 'Synthetic confirmed delete page',
      slug: `${account.handle}-delete-one`,
      category: 'Education',
    }),
    second = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
      name: 'Synthetic uncertain delete page',
      slug: `${account.handle}-delete-two`,
      category: 'Education',
    });
  await signIn(page, account);
  const main = page.locator('main#main'),
    headers = {
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
      Authorization: `Bearer ${token}`,
    };
  for (const [brand, lost] of [
    [first, false],
    [second, true],
  ] as const) {
    const native = `/api/v1/pages/${brand.id}`,
      href = `/pages/${brand.id}/publication`;
    await page.goto(href);
    const open = main.getByRole('button', { name: 'Delete page', exact: true });
    await expect(open).toBeEnabled();
    await open.click();
    const typed = main.getByLabel('Page address slug', { exact: true }),
      confirm = main.getByRole('button', { name: 'Confirm page deletion', exact: true });
    await expect(typed).toBeEditable();
    await typed.fill(`${brand.slug}-wrong`);
    await expect(confirm).toBeDisabled();
    expect((await request.get(`${API_URL}${native}`, { headers })).status()).toBe(200);
    await typed.fill(brand.slug);
    await expect(confirm).toBeEnabled();
    let writes = 0;
    if (lost)
      await page.route(`**${href}`, async (intercepted) => {
        if (
          intercepted.request().method() !== 'POST' ||
          !intercepted.request().postData()?.includes(brand.slug)
        ) {
          await intercepted.continue();
          return;
        }
        writes++;
        const response = await intercepted.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        await intercepted.abort('failed');
      });
    await confirm.click();
    await expect(
      main.getByText(
        lost
          ? 'We couldn’t confirm this page deletion. Review your current managed pages before taking another action.'
          : 'The page deletion was confirmed. Review your current managed pages.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Publish page', exact: true })).toHaveCount(0);
    expect((await request.get(`${API_URL}${native}`, { headers })).status()).toBe(404);
    const review = page.waitForResponse(
      (r) =>
        r.request().isNavigationRequest() &&
        new URL(r.url()).pathname === '/pages/managed' &&
        r.status() === 200,
    );
    await main.getByRole('link', { name: 'Review your managed pages', exact: true }).click();
    await review;
    await expect(
      main.getByRole('heading', { name: 'Pages you manage', exact: true }),
    ).toBeVisible();
    await expect(main.getByText(brand.name, { exact: true })).toHaveCount(0);
    if (!lost) await expect(main.getByText(second.name, { exact: true })).toBeVisible();
    if (lost) expect(writes).toBe(1);
  }
});
