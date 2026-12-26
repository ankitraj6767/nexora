import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

test('uncertain synthetic report stays locked and reporter alone can review their bounded history', async ({
  page,
  browser,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable synthetic local moderation fixture only',
  );
  test.slow();
  const reporter = await createVerifiedAccount('e2ereportown');
  const author = await createVerifiedAccount('e2ereporttarget');
  const reporterToken = await tokenFor(reporter);
  const authorToken = await tokenFor(author);
  const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
    body: 'Disposable synthetic post for report receipt test',
    audience: 'PUBLIC',
  });
  await signIn(page, reporter);
  await page.goto(`/p/${post.id}`);
  const main = page.getByRole('main');
  await main.getByLabel('More actions for this post').click();
  await main.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = main.getByRole('dialog');
  const reason = dialog.getByLabel('Reason');
  const detail = dialog.getByLabel('Anything else?', { exact: false });
  await reason.selectOption('SPAM');
  const text = 'Synthetic report-only detail, never a visible history field';
  await detail.fill(text);
  let writes = 0;
  await page.route(`**/p/${post.id}`, async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(text)) {
      await route.continue();
      return;
    }
    writes++;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  const submit = dialog.getByRole('button', { name: 'Send report', exact: true });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'We couldn’t confirm whether your report was received.',
  );
  await expect(detail).toHaveValue(text);
  await expect(reason).toHaveValue('SPAM');
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole('heading', { name: 'Thanks — we have it' })).toHaveCount(0);
  expect(writes).toBe(1);
  const rows = await apiAs<
    { reportId: string; reason: string; targetType: string; status: string }[]
  >(reporterToken, 'GET', '/api/v1/reports?limit=50');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ reason: 'SPAM', targetType: 'POST', status: 'RECEIVED' });
  expect(rows[0]).not.toHaveProperty('targetId');
  expect(rows[0]).not.toHaveProperty('caseId');
  expect(rows[0]).not.toHaveProperty('detail');
  await dialog.getByRole('link', { name: 'Review your reports', exact: true }).click();
  await page.waitForURL('**/settings/reports');
  await expect(main.getByRole('heading', { name: 'Your reports' })).toBeVisible();
  const row = main.getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Spam');
  await expect(row).toContainText('Received');
  await expect(main.getByText(text, { exact: true })).toHaveCount(0);
  expect(writes).toBe(1);

  const authorContext = await browser.newContext();
  try {
    const authorPage = await authorContext.newPage();
    await signIn(authorPage, author);
    await authorPage.goto('/settings/reports');
    // Scope to the committed main region, never the hidden streaming fallback.
    const authorMain = authorPage.locator('main#main');
    const emptyHistory = authorMain.getByText('There are no reports in this history.', {
      exact: true,
    });
    await expect(emptyHistory).toHaveCount(1);
    await expect(emptyHistory).toBeVisible();
    await expect(authorMain.getByRole('listitem')).toHaveCount(0);
  } finally {
    await authorContext.close();
  }
  expect(await apiAs<unknown[]>(authorToken, 'GET', '/api/v1/reports?limit=50')).toEqual([]);
});
