import { test, expect } from '@playwright/test';
import {
  API_URL,
  clearRateLimits,
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
} from './helpers/staff';

test.describe('case metadata browser', () => {
  test('moderator filters a disposable reported case and explicitly opens its separate detail', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cbrowses');
    const { account: reporter, accessToken: reporterToken } = await createAccount('cbrowser');
    clearRateLimits();
    const response = await fetch(`${API_URL}/api/v1/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
        Authorization: `Bearer ${reporterToken}`,
      },
      body: JSON.stringify({ reason: 'SPAM', targetType: 'USER', targetId: subject.userId }),
    });
    expect(response.status).toBe(201);
    const { caseId } = (await response.json()) as { caseId: string };
    expect(caseId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);

    const { account: moderator, accessToken } = await createAccount('cbrowsem');
    await enrolTotp(moderator, accessToken);
    grantRole(moderator, 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/moderation-history');
    await page.getByRole('link', { name: 'Browse cases', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Case browser' })).toBeVisible();
    await page.getByLabel('Status', { exact: true }).selectOption('OPEN');
    await page.getByLabel('Reason', { exact: true }).selectOption('SPAM');
    await page.getByLabel('Target type', { exact: true }).selectOption('PROFILE');
    await page.getByLabel('Known target id').fill(subject.userId);
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await expect(page).toHaveURL(/targetType=PROFILE/);
    const table = page.getByRole('table', { name: 'Case browser results' });
    const link = table.locator(`a[href="/cases/${caseId}"]`);
    await expect(link).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
    const markup = await table.innerHTML();
    expect(markup).not.toContain(subject.userId);
    expect(markup).not.toContain(reporter.userId);
    await expect(table.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Snapshot' })).toHaveCount(0);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/cases/${caseId}$`));
    await expect(page.getByRole('heading', { name: 'Reported content' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Snapshot' })).toHaveCount(0);
  });

  test('an operations-only reviewer receives the named refusal, with no case result table', async ({
    page,
  }) => {
    const { account, accessToken } = await createAccount('cbrowseo');
    await enrolTotp(account, accessToken);
    grantRole(account, 'OPERATIONS_ADMIN');
    await signIn(page, account);
    await page.goto('/cases');
    const main = page.locator('main#main');
    await expect(main.getByRole('heading', { level: 1, name: 'Case browser' })).toBeVisible();
    await expect(main.getByText(/You don[’']t have access to this section\./)).toBeVisible();
    await expect(main.getByText('moderation:case:read', { exact: true })).toBeVisible();
    await expect(main.getByRole('table', { name: 'Case browser results' })).toHaveCount(0);
  });
});
