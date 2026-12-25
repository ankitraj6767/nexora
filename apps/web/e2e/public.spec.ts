import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Public routes for anonymous visitors (brief §83, §84).
 *
 * Every test here uses a browser with no session at all — which is what a crawler, a link preview and a
 * first-time visitor from a shared link have. The assertions are the privacy contract as much as the SEO one:
 * a public post renders in the light public shell; a friends-only post is simply not found; and nothing an
 * anonymous render describes (metadata, JSON-LD) comes from anywhere but the public read.
 */
test.describe('public pages for signed-out visitors', () => {
  test('the outside-app deletion guide is public and keeps the signed-in action separate', async ({
    page,
  }) => {
    const response = await page.goto('/account-deletion');
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(/\/account-deletion$/);
    const guide = page.getByRole('main');
    const title = 'Request deletion of your Nexora account';
    await expect(guide.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(guide.locator('form, input')).toHaveCount(0);
    const openSettings = guide.getByRole('link', { name: 'Open account deletion settings' });
    await expect(openSettings).toBeVisible();
    await expect(openSettings).toHaveAttribute('href', '/settings/account#danger');
    const recoveryLink = guide.getByRole('link', { name: 'Forgot your password?' });
    await expect(recoveryLink).toHaveAttribute('href', '/forgot-password');
    const signInLink = guide.getByRole('link', { name: 'Sign in (opens a new tab)' });
    await expect(signInLink).toHaveAttribute('href', '/login');
    await expect(signInLink).toHaveAttribute('target', '_blank');
    await expect(signInLink).toHaveAttribute('rel', 'noopener noreferrer');
    const context = page.context();
    const [signInPage] = await Promise.all([context.waitForEvent('page'), signInLink.click()]);
    await expect(signInPage).toHaveURL(/\/login$/);
    await expect(signInPage.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(await signInPage.evaluate(() => window.opener === null)).toBe(true);
    await expect(page).toHaveURL(/\/account-deletion$/);
    await signInPage.close();

    // The guide does not mint a session or begin a mutation. Its authenticated link still gates.
    await openSettings.click();
    await expect(page).toHaveURL(/\/login(?:#danger)?$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const privateHeading = page.getByRole('heading', { name: 'Account and data', exact: true });
    const deletionButton = page.getByRole('button', { name: 'Delete account', exact: true });
    await expect(privateHeading).toHaveCount(0);
    await expect(deletionButton).toHaveCount(0);
  });

  test('the account deletion guide is discoverable and keyboard accessible', async ({ page }) => {
    await page.goto('/');
    const entry = page.getByRole('link', { name: 'Account deletion', exact: true });
    await expect(entry).toHaveAttribute('href', '/account-deletion');
    await entry.click();
    await expect(page).toHaveURL(/\/account-deletion$/);

    // Start a fresh document, so a pointer click has not set the sequential-focus starting point.
    await page.goto('/account-deletion');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /skip to content/i })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('a public post renders in the public shell with canonical and noindex for an unindexed author', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2epub');
    const token = await tokenFor(author);
    const body = `Public hello ${Date.now()}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body,
      audience: 'PUBLIC',
    });

    await page.goto(`/p/${post.id}`);
    await expect(page.getByText(body)).toBeVisible();

    // The public shell: sign-in and sign-up calls to action, and none of the signed-in chrome.
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Create an account' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /sign out/i })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);

    // No controls that would 401: one sign-in link instead of the reaction buttons.
    await expect(page.getByRole('link', { name: 'Sign in to react' })).toBeVisible();
    await expect(page.getByRole('button', { name: /like this post/i })).toHaveCount(0);

    // Canonical URL, and noindex: the author has not opted into search (ProfileView.indexable is not true).
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/p/${post.id}$`),
    );
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('meta[property="og:title"]')).toHaveCount(1);
    await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
  });

  test('a friends-only post is not found for a stranger, and its text is nowhere in the page', async ({
    page,
  }) => {
    const author = await createVerifiedAccount('e2epriv2');
    const token = await tokenFor(author);
    const body = `Friends only ${Date.now()}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body,
      audience: 'FRIENDS',
    });

    await page.goto(`/p/${post.id}`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(await page.content()).not.toContain(body);
    // Next adds its own `noindex` to a not-found render alongside the page's, so every one is checked.
    const robots = await page
      .locator('meta[name="robots"]')
      .evaluateAll((tags) => tags.map((tag) => tag.getAttribute('content') ?? ''));
    expect(robots.length).toBeGreaterThan(0);
    for (const content of robots) {
      expect(content).toContain('noindex');
    }
  });

  test('a profile renders for a stranger with only public posts', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eprof');
    const token = await tokenFor(author);
    const visible = `Seen by all ${Date.now()}`;
    const hidden = `Followers only ${Date.now()}`;
    await apiAs(token, 'POST', '/api/v1/posts', { body: visible, audience: 'PUBLIC' });
    await apiAs(token, 'POST', '/api/v1/posts', { body: hidden, audience: 'FOLLOWERS' });

    await page.goto(`/u/${author.handle}`);
    await expect(page.getByRole('heading', { level: 1, name: author.displayName })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in to follow' })).toBeVisible();
    await expect(page.getByText(visible)).toBeVisible();
    await expect(page.getByText(hidden)).toHaveCount(0);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/u/${author.handle}$`),
    );
    // Until the account opts into search engines, a profile is never indexable.
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  });

  test('a public event carries Event JSON-LD that is escaped and never includes the joining link', async ({
    page,
  }) => {
    test.slow();
    const host = await createVerifiedAccount('e2eld');
    const token = await tokenFor(host);
    // A title that would close the script element if the JSON were embedded naively.
    const title = `Talk </script><script>window.__pwned=1</script> ${Date.now()}`;
    const event = await apiAs<{ id: string }>(token, 'POST', '/api/v1/events', {
      title,
      startsAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
      timezone: 'Asia/Kolkata',
      visibility: 'PUBLIC',
      online: true,
      onlineUrl: 'https://meet.example.com/very-secret-room',
    });

    await page.goto(`/e/${event.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Talk');
    await expect(page.getByRole('link', { name: 'Sign in to answer' })).toBeVisible();

    const script = page.locator('script[type="application/ld+json"]');
    await expect(script).toHaveCount(1);
    const raw = (await script.textContent()) ?? '';
    expect(raw).not.toContain('</script>');
    const data = JSON.parse(raw) as {
      '@type': string;
      name: string;
      location: { '@type': string };
    };
    expect(data['@type']).toBe('Event');
    expect(data.name).toBe(title);
    expect(data.location['@type']).toBe('VirtualLocation');
    expect(raw).not.toContain('meet.example.com');
    expect(await page.content()).not.toContain('very-secret-room');
    expect(
      await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned),
    ).toBeUndefined();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index/);
    await expect(page.locator('meta[name="robots"]')).not.toHaveAttribute('content', /noindex/);
  });

  test('robots.txt disallows app-only routes and the sitemap is served', async ({ request }) => {
    const robots = await (await request.get('/robots.txt')).text();
    for (const path of ['/settings', '/messages', '/api/', '/search', '/feed']) {
      expect(robots).toContain(`Disallow: ${path}`);
    }
    expect(robots).toMatch(/Sitemap: .*\/sitemap\.xml/);

    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.ok()).toBe(true);
    // A sitemap index of per-type shards (lib/sitemap-index.ts); every shard is a plain urlset.
    const index = await sitemap.text();
    expect(index).toContain('<sitemapindex');
    const shard = /<loc>[^<]*(\/sitemap\/static\.xml)<\/loc>/.exec(index)?.[1];
    expect(shard).toBeDefined();
    const staticShard = await request.get(shard ?? '/sitemap/static.xml');
    expect(staticShard.ok()).toBe(true);
    const staticXml = await staticShard.text();
    expect(staticXml).toContain('<urlset');
    expect(staticXml).toMatch(/<loc>[^<]*\/account-deletion<\/loc>/);
  });

  test('a signed-in reader gets the app shell on the same public route', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eshell');
    const token = await tokenFor(author);
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body: `Shell check ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /like this post/i })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in to react' })).toHaveCount(0);
  });
});
