import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

function local(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

type Catalogue = { settings: { key: string; value: string; explicit: boolean }[] };
test('synthetic owner saves one privacy change and retains unrelated inherited settings', async ({
  page,
  baseURL,
}) => {
  test.skip(
    !local(API_URL) || !local(baseURL),
    'Privacy fixture requires isolated loopback API and web.',
  );
  const account = await createVerifiedAccount('e2eprivacy');
  const token = await tokenFor(account);
  const before = await apiAs<Catalogue>(token, 'GET', '/api/v1/privacy/settings');
  const searchKey = 'privacy.profile.searchability';
  const suggestKey = 'privacy.profile.suggest_to_others';
  const search = before.settings.find(({ key }) => key === searchKey);
  const unrelated = before.settings.find(({ key }) => key === suggestKey);
  expect(search).toBeDefined();
  expect(unrelated).toBeDefined();
  const next = search?.value === 'NO_ONE' ? 'FRIENDS' : 'NO_ONE';

  await signIn(page, account);
  await page.goto('/settings/privacy');
  const main = page.locator('main#main');
  const control = main
    .getByLabel('Who can find you in search', { exact: true })
    .filter({ visible: true });
  await expect(control).toHaveValue(search?.value ?? '');
  await expect(control).toBeEnabled();
  await control.selectOption(next);
  await expect(control).toHaveValue(next);
  const save = main
    .getByRole('button', { name: 'Save changes', exact: true })
    .filter({ visible: true });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(main.getByText('Saved.', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.reload();
  await expect(control).toHaveValue(next);
  const after = await apiAs<Catalogue>(token, 'GET', '/api/v1/privacy/settings');
  expect(after.settings.find(({ key }) => key === searchKey)).toMatchObject({
    value: next,
    explicit: true,
  });
  expect(after.settings.find(({ key }) => key === suggestKey)).toEqual(unrelated);
});
