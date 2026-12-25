import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

test('settings search filters real links, announces no result, clears and navigates', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2esettingssearch');
  await signIn(page, account);
  await page.goto('/settings');
  const main = page.getByRole('main');
  const search = main.getByRole('searchbox', { name: 'Search settings' });
  const security = main.getByRole('link', { name: /^Security/ });
  const profile = main.getByRole('link', { name: /^Profile/ });
  await expect(profile).toBeVisible();

  await expect(async () => {
    await search.fill('');
    await search.fill('passkeys password');
    await expect(security).toBeVisible({ timeout: 2_000 });
    await expect(profile).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });

  await search.fill('nothing matches here');
  const noMatch = main
    .getByRole('status')
    .filter({ hasText: /^No settings match your search\. Try a different word\.$/ })
    .filter({ visible: true });
  await expect(noMatch).toHaveText('No settings match your search. Try a different word.');
  await expect(security).toHaveCount(0);
  await main.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(profile).toBeVisible();

  await search.fill('password');
  await security.click();
  await expect(page).toHaveURL(/\/settings\/security$/);
});
