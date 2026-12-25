import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import { gradientPng } from './helpers/png';
function local(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}
test('a stale profile image slot cannot clear a newer synthetic own avatar', async ({
  page,
  baseURL,
}) => {
  test.skip(!local(API_URL) || !local(baseURL), 'Requires isolated loopback fixtures.');
  test.setTimeout(120000);
  const account = await createVerifiedAccount('e2eavatarstale');
  const token = await tokenFor(account);
  await signIn(page, account);
  await page.goto('/settings/profile');
  await page
    .getByLabel('Choose a profile photo', { exact: true })
    .setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: gradientPng(400, 400) });
  await expect(page.getByText(/your profile photo was updated/i)).toBeVisible({ timeout: 30000 });
  type Profile = { avatarMediaId?: string | null };
  const first = await apiAs<Profile>(token, 'GET', '/api/v1/users/me');
  expect(first.avatarMediaId).toBeTruthy();
  const second = await page.context().newPage();
  try {
    await second.goto('/settings/profile');
    await second
      .getByLabel('Choose a profile photo', { exact: true })
      .setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: gradientPng(420, 420) });
    await expect(second.getByText(/your profile photo was updated/i)).toBeVisible({
      timeout: 30000,
    });
  } finally {
    await second.close();
  }
  const newer = await apiAs<Profile>(token, 'GET', '/api/v1/users/me');
  expect(newer.avatarMediaId).toBeTruthy();
  expect(newer.avatarMediaId).not.toBe(first.avatarMediaId);
  const remove = page.getByRole('button', { name: 'Remove', exact: true }).first();
  await remove.click();
  await expect(
    page.getByText(
      'We couldn’t confirm your profile was saved. Reload your profile to check before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(remove).toBeDisabled();
  expect((await apiAs<Profile>(token, 'GET', '/api/v1/users/me')).avatarMediaId).toBe(
    newer.avatarMediaId,
  );
  await page.getByRole('button', { name: 'Reload and check photo', exact: true }).first().click();
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect(page.getByText(/your profile photo was removed/i)).toBeVisible();
  expect((await apiAs<Profile>(token, 'GET', '/api/v1/users/me')).avatarMediaId ?? null).toBeNull();
});
