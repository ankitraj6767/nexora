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
  const posts = filters.getByRole('link', { name: 'Posts', exact: true });
  const isPostsSearch = (url: URL) =>
    onSearch(url) &&
    url.searchParams.get('tab') === 'posts' &&
    url.searchParams.get('q') === 'new friends';
  const [tabRequest] = await Promise.all([
    page.waitForRequest(
      (request) =>
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        isPostsSearch(new URL(request.url())),
    ),
    posts.click(),
  ]);
  expect(tabRequest.method()).toBe('GET');
  await expect(page).toHaveURL(isPostsSearch);
  await expect(posts).toHaveAttribute('aria-current', 'page');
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

test('a search link with repeated settings lets the signed-in user start over', async ({
  page,
}) => {
  await signIn(page, await createVerifiedAccount('e2esearchlink'));
  for (const entries of [
    [
      ['q', 'monsoon walks'],
      ['q', 'coastal walks'],
    ],
    [
      ['q', 'monsoon walks'],
      ['tab', 'posts'],
      ['since', '2026-11-01'],
      ['since', '2026-11-20'],
    ],
    [
      ['q', 'monsoon walks'],
      ['tab', 'posts'],
      ['cursor', 'older-page'],
      ['cursor', 'newer-page'],
    ],
  ]) {
    const query = new URLSearchParams(entries);
    query.set('from', 'onboarding-people');
    expect((await page.goto('/search?' + query.toString()))?.status()).toBe(200);
    const notice = page.getByRole('alert').filter({ hasText: 'Some settings are repeated' });
    await expect(notice).toContainText('Some settings are repeated in this search link.');
    await expect(notice.getByRole('link', { name: 'Start a new search' })).toHaveAttribute(
      'href',
      '/search?from=onboarding-people',
    );
    await expect(page.getByRole('link', { name: 'Back to onboarding' })).toHaveAttribute(
      'href',
      '/onboarding/people',
    );
  }
  await page.getByRole('link', { name: 'Start a new search' }).click();
  await expect(page.getByRole('combobox', { name: /search/i })).toHaveValue('');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Some settings are repeated' }),
  ).toHaveCount(0);
});
