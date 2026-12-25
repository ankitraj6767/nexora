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
type Limits = {
  active: boolean;
  enabledAt?: string;
  expiresAt?: string;
  surfaces: string[];
  nonFollowers: boolean;
  recentFollowers: boolean;
};
const path = '/api/v1/users/me/interaction-limits';
test('interaction limits reject a stale removal and confirm only the exact current own state', async ({
  page,
  baseURL,
}) => {
  test.skip(!local(API_URL) || !local(baseURL), 'Requires isolated loopback fixtures.');
  const account = await createVerifiedAccount('e2esafetylimits');
  const token = await tokenFor(account);
  await signIn(page, account);
  await page.goto('/settings/interaction-limits');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Turn on limits', exact: true }).click();
  await expect(main.getByText('Limits saved.', { exact: true })).toBeVisible();
  const initial = await apiAs<Limits>(token, 'GET', path);
  expect(initial).toMatchObject({ active: true, nonFollowers: true, recentFollowers: true });
  await apiAs<Limits>(token, 'PUT', path, {
    durationDays: 3,
    surfaces: ['COMMENTS'],
    nonFollowers: true,
    recentFollowers: false,
  });
  const replacement = await apiAs<Limits>(token, 'GET', path);
  const remove = main.getByRole('button', { name: 'Turn off limits', exact: true });
  await remove.click();
  await remove.click();
  await expect(
    main.getByText(
      'We couldn’t confirm your interaction limits. Reload to check the current policy before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Last confirmed status' })).toBeVisible();
  await expect(remove).toBeDisabled();
  const retained = await apiAs<Limits>(token, 'GET', path);
  expect(retained).toMatchObject({
    active: true,
    surfaces: ['COMMENTS'],
    recentFollowers: false,
    enabledAt: replacement.enabledAt,
  });
  await main.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(remove).toBeEnabled();
  await remove.click();
  await remove.click();
  await expect(main.getByText('Limits turned off.', { exact: true })).toBeVisible();
  expect(await apiAs<Limits>(token, 'GET', path)).toMatchObject({
    active: false,
    surfaces: [],
    nonFollowers: false,
    recentFollowers: false,
  });
});
type Mute = { keyword: string; scope: string; createdAt: string; expiresAt?: string | null };
const mutePath = '/api/v1/graph/muted-keywords';
test('muted words preserve the owner’s current row and never remove a stale view', async ({
  page,
  baseURL,
}) => {
  test.skip(!local(API_URL) || !local(baseURL), 'Requires isolated loopback fixtures.');
  const account = await createVerifiedAccount('e2esafetymuted');
  const token = await tokenFor(account);
  await signIn(page, account);
  await page.goto('/settings/muted-words');
  const main = page.getByRole('main');
  await main.getByLabel('Word, phrase or #hashtag', { exact: true }).fill('Café');
  await main.getByLabel('Mute in', { exact: true }).selectOption('FEED');
  await main.getByRole('button', { name: 'Mute', exact: true }).click();
  await expect(main.getByText('Muted “cafe”.', { exact: true })).toBeVisible();
  expect(
    (await apiAs<Mute[]>(token, 'GET', mutePath)).find((row) => row.keyword === 'cafe'),
  ).toMatchObject({ scope: 'FEED' });
  await apiAs<Mute>(token, 'POST', mutePath, { keyword: 'cafe', scope: 'NOTIFICATIONS' });
  const replacement = (await apiAs<Mute[]>(token, 'GET', mutePath)).find(
    (row) => row.keyword === 'cafe',
  );
  const remove = main.getByRole('button', { name: 'Unmute “cafe”', exact: true });
  await remove.click();
  await expect(
    main.getByText(
      'We couldn’t confirm the muted-word change. Reload to check your current muted words before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(main.getByText('Last confirmed muted words', { exact: true })).toBeVisible();
  await expect(remove).toBeDisabled();
  expect(
    (await apiAs<Mute[]>(token, 'GET', mutePath)).find((row) => row.keyword === 'cafe'),
  ).toEqual(replacement);
  await main.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect(main.getByText('Unmuted “cafe”.', { exact: true })).toBeVisible();
  expect(
    (await apiAs<Mute[]>(token, 'GET', mutePath)).find((row) => row.keyword === 'cafe'),
  ).toBeUndefined();
});
