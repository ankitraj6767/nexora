import { expect, test } from '@playwright/test';
import { signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { userIdFor } from './helpers/graph';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageView } from '@/lib/types';
type RequestView = {
  id: string;
  pageId: string;
  requestedBy: string;
  state: string;
  createdAt: string;
};
test('native verification request pending receipt and committed lost request preserve draft and bounded current history', async ({
  page,
  context,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit'),
    actor = await userIdFor(token);
  const first = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
      name: 'Synthetic verification confirmed',
      slug: `${account.handle}-verify-one`,
      category: 'Education',
    }),
    second = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
      name: 'Synthetic verification lost',
      slug: `${account.handle}-verify-two`,
      category: 'Education',
    });
  await signIn(page, account);
  const main = page.locator('main#main');
  await page.goto(`/pages/${first.id}/verification`);
  await expect(
    main.getByText('Publish this page before requesting verification.', { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Submit verification request', exact: true }),
  ).toHaveCount(0);
  for (const brand of [first, second])
    await apiAs(token, 'POST', `/api/v1/pages/${brand.id}/state`, { state: 'PUBLISHED' });
  for (const [brand, lost] of [
    [first, false],
    [second, true],
  ] as const) {
    const route = `/api/v1/pages/${brand.id}/verification`,
      href = `/pages/${brand.id}/verification`;
    expect(await apiAs<RequestView[]>(token, 'GET', route)).toEqual([]);
    await page.goto(`/pages/${brand.id}`);
    await main.getByRole('link', { name: 'Verification', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/pages/${brand.id}/verification$`));
    const evidence = main.getByLabel('Evidence references (optional)', { exact: true }),
      submit = main.getByRole('button', { name: 'Submit verification request', exact: true });
    await expect(evidence).toBeEditable();
    const text = `Synthetic public reference ${brand.slug}`;
    await evidence.fill(text);
    let writes = 0;
    if (lost)
      await page.route(`**${href}`, async (intercepted) => {
        if (
          intercepted.request().method() !== 'POST' ||
          !intercepted.request().postData()?.includes(text)
        ) {
          await intercepted.continue();
          return;
        }
        writes++;
        const response = await intercepted.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        await intercepted.abort('failed');
      });
    await submit.click();
    await expect(
      main.getByText(
        lost
          ? 'We couldn’t confirm this verification request. Your draft is still here. Review the current requests before trying again.'
          : 'Your verification request was submitted and is pending review.',
        { exact: true },
      ),
    ).toBeVisible();
    const history = await apiAs<RequestView[]>(token, 'GET', route);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ pageId: brand.id, requestedBy: actor, state: 'PENDING' });
    expect((await apiAs<PageView>(token, 'GET', `/api/v1/pages/${brand.id}`)).verified).toBe(false);
    await expect(submit).toHaveCount(0);
    if (lost) {
      await expect(evidence).toHaveValue(text);
      await expect(evidence).not.toBeEditable();
      expect(writes).toBe(1);
      const opened = context.waitForEvent('page');
      await main
        .getByRole('link', { name: 'Review current requests (opens in a new tab)', exact: true })
        .click();
      const review = await opened;
      try {
        const reviewMain = review.locator('main#main');
        await expect(reviewMain.getByText('Pending review', { exact: true })).toBeVisible();
        await expect(
          reviewMain.getByRole('button', { name: 'Submit verification request', exact: true }),
        ).toHaveCount(0);
        await expect(evidence).toHaveValue(text);
        expect(writes).toBe(1);
      } finally {
        await review.close();
      }
    } else {
      const read = page.waitForResponse(
        (r) =>
          r.request().isNavigationRequest() &&
          new URL(r.url()).pathname === href &&
          r.status() === 200,
      );
      await main.getByRole('link', { name: 'Review current requests', exact: true }).click();
      await read;
      await expect(main.getByText('Pending review', { exact: true })).toBeVisible();
      await expect(submit).toHaveCount(0);
    }
  }
});
