import { expect, test } from '@playwright/test';
import { API_URL, createAccount, enrolTotp, grantRole, signIn, sql } from './helpers/staff';

/**
 * Synthetic SEV4 record only in the disposable staff browser CI database. Never run this mutating
 * fixture against a developer/shared/production instance or any notification provider.
 */
test('synthetic incident opens, mitigates, resolves, reopens and resolves with authoritative timeline', async ({
  page,
}) => {
  test.skip(
    process.env.GITHUB_ACTIONS !== 'true' ||
      API_URL !== 'http://localhost:8080' ||
      process.env.NEXORA_PG_HOST !== 'localhost' ||
      process.env.NEXORA_PG_DB !== 'nexora' ||
      process.env.NEXORA_PG_PORT !== '5432',
    'Disposable loopback GitHub Actions staff fixture only',
  );
  const { account, accessToken } = await createAccount('csinc');
  await enrolTotp(account, accessToken);
  grantRole(account, 'OPERATIONS_ADMIN');
  await signIn(page, account);
  await page.goto('/incidents');
  await expect(page.getByRole('heading', { name: 'Incidents', level: 1 })).toBeVisible();
  const title = `Synthetic SEV4 CI fixture ${Date.now().toString(36)}`;
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('radio', { name: /^SEV4\b/ }).check();
  await page
    .getByLabel('Summary', { exact: true })
    .fill('Synthetic browser test only. No operational impact or notification.');
  await page.getByLabel('Runbook', { exact: true }).fill('RB-07');
  const confirm = async (label: string, button: string) => {
    await page.getByRole('button', { name: label, exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ visible: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: button, exact: true }).click();
  };
  await confirm('Open incident', 'Open incident');
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  const detail = new URL(page.url());
  const id = /^\/incidents\/([0-9a-f-]{36})$/i.exec(detail.pathname)?.[1];
  expect(id).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  if (!id) throw Error('Synthetic incident detail ID missing');
  // Exact UUID from the newly created synthetic detail only; no other records or sensitive data.
  const state = () =>
    sql(
      `SELECT status, mitigated_at IS NOT NULL, resolved_at IS NOT NULL FROM admin_incident WHERE id='${id}' AND created_by='${account.userId}'`,
    );
  expect(state()).toBe('OPEN|f|f');
  async function transition(target: 'Mitigated' | 'Resolved' | 'Open', expected: string) {
    await page.getByRole('radio', { name: new RegExp(`^${target}\\b`) }).check();
    await confirm('Save incident', 'Save');
    await expect(
      page.getByRole('status').filter({ hasText: `is ${target.toLowerCase()}.` }),
    ).toBeVisible();
    // Fresh document read from the API-backed detail, independently of the server-action receipt.
    const fresh = await page.goto(detail.pathname);
    expect(fresh?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
    await expect(page.getByRole('radio', { name: new RegExp(`^${target}\\b`) })).toBeChecked();
    expect(state()).toBe(expected);
  }
  await transition('Mitigated', 'MITIGATED|t|f');
  await transition('Resolved', 'RESOLVED|t|t');
  await transition('Open', 'OPEN|f|f');
  // Leave only a resolved synthetic record in the disposable fixture.
  await transition('Resolved', 'RESOLVED|t|t');
  await expect(page.getByText('No summary yet.', { exact: true })).toHaveCount(0);
});
