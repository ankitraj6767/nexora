import { test, expect, type Page } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

async function expectRobotsDirectives(page: Page, expected: readonly [string, string]) {
  // Metadata can be streamed into the body or appear twice in the head during navigation.
  // Every copy must state the same policy; choosing a single tag could hide a conflict.
  const tags = page.locator('meta[name="robots" i]');
  await expect.poll(() => tags.count()).toBeGreaterThan(0);
  const directives = await tags.evaluateAll((elements) =>
    elements.map((element) =>
      Array.from(
        new Set(
          (element.getAttribute('content') ?? '')
            .split(',')
            .map((token) => token.trim().toLowerCase())
            .filter(Boolean),
        ),
      ).sort(),
    ),
  );
  expect(directives.length).toBeGreaterThan(0);
  for (const tokens of directives) expect(tokens).toEqual([...expected].sort());
}

/**
 * Accessibility checks that a machine can actually settle.
 *
 * These do not amount to a WCAG audit, and this file should not be read as one. Contrast on
 * rendered text, screen-reader comprehensibility and the usability of the whole flow all need
 * manual testing with real assistive technology — that is stated in TESTING.md and remains open.
 *
 * What is worth automating is the set of regressions that are invisible in review and trivially
 * caught here: a skip link that stops working, a form control losing its label, a focus ring
 * removed by a styling change, a page that ships without an h1.
 */

test.describe('accessibility', () => {
  test('the first tab stop is a skip link that moves focus to the main content', async ({
    page,
  }) => {
    // The landing page, not /login.
    //
    // /login and /register autofocus their first field, which is the right call on a screen whose
    // only purpose is that one form. It also means focus starts *inside* the form, so the skip link
    // — which precedes it in the DOM — cannot be reached by tabbing forward. That is not a defect:
    // an auth page has no navigation to skip past. The link earns its keep on pages that do have a
    // navigation rail, so that is where it is tested.
    await page.goto('/');

    // Tab straight from the fresh document. Clicking first would be wrong: a click sets the
    // sequential-focus starting point to the clicked element, and every clickable region sits after
    // the skip link, so Tab would move past it and fail against a page that is actually correct.
    await page.keyboard.press('Tab');

    // Asserted by role and name rather than by reading :focus, so the check is about the
    // accessibility tree rather than a CSS pseudo-class.
    const skipLink = page.getByRole('link', { name: /skip to content/i });
    await expect(skipLink).toBeFocused();

    // Off-screen until focused, so it does not clutter the visual design. Focused, it must be on
    // screen — a skip link that stays at left:-9999px while focused is invisible to a sighted
    // keyboard user, who then has no idea where their focus went.
    const box = await skipLink.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);

    // Following it must actually move focus, not merely change the URL fragment. A skip link that
    // scrolls without moving focus leaves a screen-reader user exactly where they were, which is
    // the failure this whole control exists to prevent.
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });

  test('keyboard users can skip the feed composer without changing tabs or pages', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2efeedskip');
    await signIn(page, account);
    const before = '2025-01-01T00:00:00Z';
    const query = '/feed?' + new URLSearchParams({ tab: 'following', before }).toString();
    await page.goto(query);
    // Next streams this route through a hidden Suspense buffer. Start the keyboard witness only
    // after the committed main contains its real navigation and skip link, rather than skipping
    // over a still-loading composer by accident.
    const main = page.locator('main#main');
    const skipFeed = main.getByRole('link', { name: 'Skip to feed tabs', exact: true });
    const feedTabs = main.getByRole('navigation', { name: 'Feed', exact: true });
    await expect(skipFeed).toHaveCount(1);
    await expect(feedTabs).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /skip to content/i })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(skipFeed).toBeFocused();
    expect((await skipFeed.boundingBox())?.x).toBeGreaterThanOrEqual(0);
    await page.keyboard.press('Enter');

    await expect(feedTabs).toBeFocused();
    const url = new URL(page.url());
    expect(url.pathname).toBe('/feed');
    expect(url.searchParams.get('tab')).toBe('following');
    expect(url.searchParams.get('before')).toBe(before);
    expect(url.hash).toBe('#feed-tabs');
    await expect(feedTabs.getByRole('link', { name: 'Following' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await page.keyboard.press('Tab');
    await expect(feedTabs.getByRole('link', { name: 'For you', exact: true })).toBeFocused();
  });

  test('form controls are reachable by their visible label', async ({ page }) => {
    await page.goto('/register');

    // getByLabel resolves through the accessibility tree, so each of these passing means the
    // control genuinely has an accessible name — not merely a <label> sitting nearby.
    for (const label of ['Name', 'Username', 'Email', 'Password', 'Date of birth']) {
      // `exact`, because getByLabel matches substrings and 'Name' would otherwise also match
      // 'Username' — a strict-mode violation rather than a passing test, but for the wrong reason.
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }

    // Help text is associated rather than merely adjacent, so it is announced with the field.
    const username = page.getByLabel('Username', { exact: true });
    const describedBy = await username.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`#${describedBy}`)).toContainText(/3.24 lower-case/i);
  });

  test('a keyboard user can complete sign-in without a pointer', async ({ page }) => {
    const account = await createVerifiedAccount('e2ekbd');

    await page.goto('/login');

    // .focus() rather than .click(): it establishes the starting point without using a pointer,
    // which is the whole premise of the test. Relying on autofocus instead would make this test
    // fail for a reason unrelated to keyboard operability the moment that attribute moved.
    await page.getByLabel('Email or username', { exact: true }).focus();
    await page.keyboard.type(account.email);
    await page.keyboard.press('Tab');
    await page.keyboard.type(account.password);
    await page.keyboard.press('Enter');

    await page.waitForURL('**/feed');
  });

  test('every page exposes exactly one h1', async ({ page }) => {
    const account = await createVerifiedAccount('e2eh1');

    // Signed-out pages first.
    for (const path of ['/', '/login', '/register']) {
      await page.goto(path);
      // One h1 per document. Zero leaves a screen reader without a title for the page; more than
      // one makes the outline meaningless.
      await expect(page.locator('h1')).toHaveCount(1);
    }

    await signIn(page, account);

    // The feed's h1 is the composer's visually-hidden label region rather than a visible heading,
    // so the count is checked on notifications where the heading is visible.
    await page.goto('/notifications');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/notifications/i);

    /*
     * Every signed-in destination that owns a visible heading, checked the same way.
     *
     * This list is not exhaustive and is deliberately additive: each entry is a page whose heading somebody could
     * plausibly get wrong while building it. `/events/new` is included as well as `/events` because a form page is
     * where the mistake usually happens — the page title and the fieldset legend both want to be the top of the
     * outline, and shipping both as `h1` makes the outline say the page has two subjects.
     */
    for (const path of ['/events', '/events/new', '/communities', '/communities/new', '/search']) {
      await page.goto(path);
      await expect(page.locator('h1'), `${path} should expose exactly one h1`).toHaveCount(1);
    }
  });

  test('interactive controls meet the 44px minimum target size', async ({ page }) => {
    await page.goto('/login');

    const submit = page.getByRole('button', { name: 'Sign in', exact: true });
    const box = await submit.boundingBox();

    // WCAG 2.5.5. A button that looks small must still have a 44px hit area, which is why the token
    // exists rather than living in one component.
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });

  test('the focus ring is not removed by styling', async ({ page }) => {
    await page.goto('/login');

    const submit = page.getByRole('button', { name: 'Sign in', exact: true });
    await submit.focus();

    // Either an outline or a box-shadow ring. `.nx-focusable` uses a shadow so the ring survives
    // inside a clipped container, so checking outline alone would produce a false failure.
    const ring = await submit.evaluate((element) => {
      const style = window.getComputedStyle(element);
      return { outline: style.outlineStyle, width: style.outlineWidth, shadow: style.boxShadow };
    });

    const hasRing =
      (ring.outline !== 'none' && ring.width !== '0px') ||
      (ring.shadow !== 'none' && ring.shadow !== '');

    expect(hasRing, 'a focused control must show a visible focus indicator').toBe(true);
  });

  test('the signed-out landing page is indexable and the feed is not', async ({ page }) => {
    await page.goto('/');
    // Public pages must be indexable for shared links to work.
    await expectRobotsDirectives(page, ['index', 'follow']);

    const account = await createVerifiedAccount('e2eseo');
    await signIn(page, account);

    // Brief §83: private content must never leak through SEO.
    await expectRobotsDirectives(page, ['noindex', 'nofollow']);
  });
});
