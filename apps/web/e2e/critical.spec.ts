import { test, expect } from '@playwright/test';

/**
 * Critical signed-out journeys, tagged `@critical`.
 *
 * Runs with the rest of the suite locally and in CI, and on its own against staging after every
 * deploy (deploy.yml, `PLAYWRIGHT_BASE_URL`). That second use is why nothing here creates an account
 * or touches the API directly: every other spec reads verification codes from the API log and clears
 * rate limits in Redis, and a deployed environment exposes neither. Each test must therefore be
 * safe to run against a shared environment — read-only, no sign-up, no sign-in attempts that would
 * spend a fail-closed login budget.
 */
test.describe('critical journeys, signed out @critical', () => {
  test('the landing page renders and its skip link reaches the main content', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press('Tab');
    const skipLink = page.getByRole('link', { name: /skip to content/i });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });

  test('sign-in is reachable and its fields are labelled', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByLabel('Email or username', { exact: true })).toBeVisible();
  });

  test('registration is reachable and every field is labelled', async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const label of ['Name', 'Username', 'Email', 'Password', 'Date of birth']) {
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }
  });

  test('an old password reset link offers a fresh recovery path without submitting', async ({
    page,
  }) => {
    // A never-issued placeholder: reaching the next form must not spend or request a credential.
    await page.goto('/reset-password?token=read-only-fixture');
    await expect(page.getByLabel('New password', { exact: true })).toBeVisible();
    const requestNew = page.getByRole('link', { name: 'Request a new link', exact: true });
    await expect(requestNew).toHaveAttribute('href', '/forgot-password');
    await requestNew.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/forgot-password$/);
    await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
  });

  test('a post that does not exist is not found, and is not indexable', async ({ page }) => {
    // A well-formed id that was never issued: the same render a hidden post gets, so this also
    // exercises the not-found path the privacy gate relies on.
    await page.goto('/p/00000000-0000-7000-8000-000000000000');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    const robots = await page
      .locator('meta[name="robots"]')
      .evaluateAll((tags) => tags.map((tag) => tag.getAttribute('content') ?? ''));
    expect(robots.length).toBeGreaterThan(0);
    for (const content of robots) {
      expect(content).toContain('noindex');
    }
  });

  test('robots.txt keeps app-only routes out of crawlers and the sitemap is served', async ({
    request,
  }) => {
    const robots = await (await request.get('/robots.txt')).text();
    for (const path of ['/settings', '/messages', '/api/', '/search', '/feed']) {
      expect(robots).toContain(`Disallow: ${path}`);
    }
    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.ok()).toBe(true);
    // A sitemap index of per-type shards (lib/sitemap-index.ts); every shard is a plain urlset.
    const index = await sitemap.text();
    expect(index).toContain('<sitemapindex');
    const shard = /<loc>[^<]*(\/sitemap\/static\.xml)<\/loc>/.exec(index)?.[1];
    expect(shard).toBeDefined();
    const staticShard = await request.get(shard ?? '/sitemap/static.xml');
    expect(staticShard.ok()).toBe(true);
    expect(await staticShard.text()).toContain('<urlset');
  });
});
