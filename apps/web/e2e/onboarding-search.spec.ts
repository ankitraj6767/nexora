import { expect, test } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

test('people search returns a new user to the same onboarding step', async ({ page }) => {
  await signIn(page, await createVerifiedAccount('e2eonbp'));
  await page.goto('/onboarding/people');
  await expect(page.getByRole('heading', { name: 'Follow a few people' })).toBeVisible();
  await page.getByRole('link', { name: 'Search for people', exact: true }).click();

  const back = page.getByRole('link', { name: 'Back to onboarding', exact: true });
  const onSearch = (url: URL) =>
    url.pathname === '/search' && url.searchParams.get('from') === 'onboarding-people';
  await expect(page).toHaveURL((url) => onSearch(url) && url.searchParams.get('tab') === 'people');
  await expect(back).toHaveAttribute('href', '/onboarding/people');

  const box = page.getByRole('combobox', { name: /search/i });
  await box.fill('new friends');
  await box.press('Enter');
  await expect(page).toHaveURL(
    (url) => onSearch(url) && url.searchParams.get('q') === 'new friends',
  );
  await expect(back).toBeVisible();

  const filters = page.getByRole('navigation', { name: 'Search filters' });
  await filters.getByRole('link', { name: 'Posts', exact: true }).click();
  await expect(page).toHaveURL((url) => onSearch(url) && url.searchParams.get('tab') === 'posts');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page).toHaveURL(
    (url) => onSearch(url) && url.searchParams.get('sort') === 'relevant',
  );
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/\/onboarding\/people$/);

  await page.goto('/search');
  await expect(back).toHaveCount(0);
  await page.goto('/search?from=onboarding-people&from=other');
  await expect(back).toHaveCount(0);
});
