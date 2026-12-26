import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

test('current visible restricted shell supports canonical community report; lost receipt stays locked and own history contains no other moderation data', async ({
  page,
  browser,
}) => {
  test.slow();
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable synthetic community report only',
  );
  const owner = await createVerifiedAccount('cmreportshellown'),
    reporter = await createVerifiedAccount('cmreportshelluser');
  const ownerToken = await tokenFor(owner),
    reporterToken = await tokenFor(reporter);
  const slug = `shell-report-${Date.now().toString(36)}`;
  const community = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/communities', {
    slug,
    name: 'Synthetic shell report',
    visibility: 'RESTRICTED',
  });
  const own = await apiAs<{ canRead: boolean; viewerRole?: string }>(
    reporterToken,
    'GET',
    `/api/v1/communities/${community.id}`,
  );
  expect(own.canRead).toBe(false);
  expect(own.viewerRole ?? null).toBeNull();
  const ownerContext = await browser.newContext();
  try {
    const ownerPage = await ownerContext.newPage();
    await signIn(ownerPage, owner);
    await ownerPage.goto(`/c/${slug}`);
    const main = ownerPage.locator('main#main');
    await expect(
      main.getByRole('heading', { name: 'Synthetic shell report', exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole('button', { name: 'Report this community', exact: true }),
    ).toHaveCount(0);
  } finally {
    await ownerContext.close();
  }
  await signIn(page, reporter);
  const path = `/c/${slug}`;
  await page.goto(path);
  const main = page.locator('main#main');
  await expect(
    main.getByRole('heading', { name: 'Synthetic shell report', exact: true }),
  ).toBeVisible();
  await main.getByRole('button', { name: 'Report this community', exact: true }).click();
  const dialog = main.getByRole('dialog'),
    reason = dialog.getByLabel('Reason'),
    detail = dialog.getByLabel('Anything else?', { exact: false });
  await expect(
    dialog.getByRole('heading', { name: 'Report this community', exact: true }),
  ).toBeVisible();
  await reason.selectOption('SPAM');
  const text = 'Synthetic community report receipt loss';
  await detail.fill(text);
  let writes = 0;
  await page.route(`**${path}`, async (route) => {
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
  expect(writes).toBe(1);
  const rows = await apiAs<
    { reportId: string; reason: string; targetType: string; status: string }[]
  >(reporterToken, 'GET', '/api/v1/reports?limit=50');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ reason: 'SPAM', targetType: 'COMMUNITY', status: 'RECEIVED' });
  expect(rows[0]).not.toHaveProperty('caseId');
  expect(rows[0]).not.toHaveProperty('targetId');
  expect(rows[0]).not.toHaveProperty('detail');
  const uncontained = await apiAs<{ quarantined: boolean }>(
    ownerToken,
    'GET',
    `/api/v1/communities/${community.id}`,
  );
  expect(uncontained.quarantined).toBe(false);
  await dialog.getByRole('link', { name: 'Review your reports', exact: true }).click();
  await page.waitForURL('**/settings/reports');
  await expect(main.getByRole('heading', { name: 'Your reports', exact: true })).toBeVisible();
  const row = main.getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Community');
  await expect(row).toContainText('Spam');
  await expect(row).toContainText('Received');
  await expect(main.getByText(text, { exact: true })).toHaveCount(0);
  expect(writes).toBe(1);
  expect(await apiAs<unknown[]>(ownerToken, 'GET', '/api/v1/reports?limit=50')).toEqual([]);
});
