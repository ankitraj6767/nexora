import { expect, test } from '@playwright/test';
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
type Row = { category: string; inApp: boolean; push: boolean; email: boolean };
type View = {
  categories: Row[];
  previewMode: string;
  quietHoursStart?: number | null;
  quietHoursEnd?: number | null;
};
const path = '/api/v1/users/me/notification-preferences';
test('notification settings save the exact owner category and retire a stale row without resending', async ({
  page,
  baseURL,
}) => {
  test.skip(!local(API_URL) || !local(baseURL), 'Requires isolated loopback fixtures.');
  const account = await createVerifiedAccount('e2enotifysettings');
  const token = await tokenFor(account);
  const before = await apiAs<View>(token, 'GET', path);
  const original = before.categories.find((row) => row.category === 'FOLLOW');
  const unrelated = before.categories.find((row) => row.category === 'MESSAGE');
  expect(original).toBeDefined();
  expect(unrelated).toBeDefined();
  await signIn(page, account);
  await page.goto('/settings/notifications');
  const main = page.getByRole('main');
  const toggle = main.getByLabel('New followers — In app', { exact: true });
  if (!original) throw Error('Missing fixture category');
  await expect(toggle).toHaveJSProperty('checked', original.inApp);
  await toggle.click();
  await expect(main.getByText('New followers: saved.', { exact: true })).toBeVisible();
  const after = await apiAs<View>(token, 'GET', path);
  expect(after.categories.find((row) => row.category === 'FOLLOW')).toEqual({
    ...original,
    inApp: !original.inApp,
  });
  expect(after.categories.find((row) => row.category === 'MESSAGE')).toEqual(unrelated);
  // A distinct synthetic client changes exactly this category after the page rendered.
  const channels = [
    ...(original.inApp ? ['IN_APP'] : []),
    ...(original.push ? ['PUSH'] : []),
    ...(original.email ? ['EMAIL'] : []),
  ];
  await apiAs<View>(token, 'PATCH', path, { categories: { FOLLOW: channels } });
  await toggle.click();
  await expect(
    main.getByText('We couldn’t confirm that change. Reload to check your settings.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(toggle).toBeDisabled();
  const final = await apiAs<View>(token, 'GET', path);
  expect(final.categories.find((row) => row.category === 'FOLLOW')).toEqual(original);
  expect(final.categories.find((row) => row.category === 'MESSAGE')).toEqual(unrelated);
  await main.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(toggle).toHaveJSProperty('checked', original.inApp);
  await expect(toggle).toBeEnabled();
});

test('notification preview and quiet hours persist exact explicit settings in the fixture', async ({
  page,
  baseURL,
}) => {
  test.skip(!local(API_URL) || !local(baseURL), 'Requires isolated loopback fixtures.');
  const account = await createVerifiedAccount('e2enotifydelivery');
  const token = await tokenFor(account);
  const initial = await apiAs<View>(token, 'GET', path);
  await signIn(page, account);
  await page.goto('/settings/notifications');
  const main = page.getByRole('main');
  const preview = main.getByLabel('Preview on external notifications', { exact: true });
  const target = initial.previewMode === 'GENERIC' ? 'SENDER_ONLY' : 'GENERIC';
  await preview.selectOption(target);
  const saved = main.getByText('Notification delivery settings saved.', { exact: true });
  await expect(saved).toBeVisible();
  await expect(preview).toHaveValue(target);
  const start = main.getByLabel('Start hour', { exact: true });
  const end = main.getByLabel('End hour', { exact: true });
  await start.selectOption('22');
  await end.selectOption('7');
  await main.getByRole('button', { name: 'Save quiet hours', exact: true }).click();
  await expect(main.getByText('Quiet hours: 22:00 to 07:00.', { exact: true })).toBeVisible();
  await end.selectOption('22');
  await main.getByRole('button', { name: 'Save quiet hours', exact: true }).click();
  await expect(main.getByText('Quiet hours are set for all day.', { exact: true })).toBeVisible();
  const allDay = await apiAs<View>(token, 'GET', path);
  expect(allDay).toMatchObject({
    previewMode: target,
    quietHoursStart: 22,
    quietHoursEnd: 22,
    categories: initial.categories,
  });
  await main.getByRole('button', { name: 'Clear quiet hours', exact: true }).click();
  await expect(main.getByText('Quiet hours are not set.', { exact: true })).toBeVisible();
  const cleared = await apiAs<View>(token, 'GET', path);
  expect(cleared.quietHoursStart ?? null).toBeNull();
  expect(cleared.quietHoursEnd ?? null).toBeNull();
  expect(cleared.categories).toEqual(initial.categories);
});
