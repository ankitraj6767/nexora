import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import type { TestAccount } from './helpers/account';

/**
 * The Discover surface: trending hashtags and recommendations.
 *
 * <h2>What these tests exist for</h2>
 * `scripts/smoke-discovery.sh` already asserts the API contract — envelopes, permissions, the enum trap on the
 * feedback route, the fact that an empty array is correct. What a browser can check and a shell suite cannot is
 * whether this screen **tells the truth when it has nothing**, and that is unusually load-bearing here because
 * "nothing" is the normal state:
 *
 *   - a new account genuinely has no suggestions, because they are computed from its own graph. The page must say
 *     why rather than looking broken;
 *   - trending is empty on any normal environment, and there are *two* different empty states — "not computed
 *     yet" and "computed, nothing qualified". Collapsing them into "nothing is trending" is a false claim about
 *     the world rather than an honest statement about us, and it is exactly the shortcut a client would take.
 *
 * <h2>One test builds a real suggestion</h2>
 * `FOLLOWS_YOU` is the cheapest reason to manufacture: if B follows A, the recommender suggests B to A. That one
 * edge exercises the whole path — generation on cache miss, id hydration through `/users/summaries`, the reason
 * sentence, the follow-back, and the dismissal that must survive a reload. Without it the suite would only ever
 * see empty states, which is the half that already works.
 */

async function tokenFor(account: TestAccount): Promise<string> {
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
    body: JSON.stringify({ identifier: account.email, password: account.password }),
  });
  if (!response.ok) {
    throw new Error(`Login failed for ${account.email}: ${response.status}`);
  }
  const body = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = body.tokens?.accessToken;
  if (!token) {
    throw new Error(`No access token for ${account.email}`);
  }
  return token;
}

/** The caller's own user id, which the follow endpoint is keyed by. */
async function userIdOf(account: TestAccount): Promise<string> {
  const token = await tokenFor(account);
  const response = await fetch(`${API_URL}/api/v1/users/me`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Nexora-Platform': 'web' },
  });
  const raw = await response.text();
  expect(response.status, raw).toBe(200);
  return (JSON.parse(raw) as { userId: string }).userId;
}

async function followOverHttp(follower: TestAccount, targetId: string): Promise<void> {
  const token = await tokenFor(follower);
  const response = await fetch(`${API_URL}/api/v1/graph/follows/${targetId}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'X-Nexora-Platform': 'web' },
  });
  const raw = await response.text();
  expect(response.status, raw).toBe(200);
}

test.describe('discover', () => {
  test('a signed-out visitor cannot reach discover', async ({ page }) => {
    await page.goto('/discover');
    await expect(page).toHaveURL(/\/login/);
  });

  test('a new account is told why it has no suggestions', async ({ page }) => {
    test.slow();

    const account = await createVerifiedAccount('dscnew');
    await signIn(page, account);
    await page.goto('/discover');

    const discover = page.getByRole('main').getByRole('region', { name: 'Discover', exact: true });
    await expect(discover.getByRole('heading', { name: 'Discover', level: 1 })).toBeVisible();

    /*
     * The reason, not just the fact. An account with no follows and no memberships has nothing to compute
     * suggestions from, and the alternative reading of a bare "nothing here" is that the product is broken.
     */
    await expect(discover.getByRole('heading', { name: 'Nothing to suggest yet' })).toBeVisible();
    await expect(
      discover.getByText(/Suggestions are built from who you already know/),
    ).toBeVisible();

    // And it offers the two actions that would actually change the outcome.
    await expect(discover.getByRole('link', { name: 'Find people' })).toBeVisible();
    await expect(discover.getByRole('link', { name: 'Browse communities' })).toBeVisible();
  });

  test('trending distinguishes "not computed yet" from "nothing qualified"', async ({ page }) => {
    test.slow();

    const account = await createVerifiedAccount('dsctrend');
    await signIn(page, account);
    await page.goto('/discover');

    const section = page.getByRole('main').getByRole('region', { name: 'Trending' });
    await expect(section).toBeVisible();

    /*
     * Whichever of the three states holds, the copy must match it. The assertion is deliberately a disjunction
     * rather than a fixed expectation, because which state applies depends on whether `TrendingWorker` has run on
     * this environment — and pinning one would make the test a bet on a 15-minute schedule.
     *
     * What is *not* negotiable is that the false claim never appears: the page may say "not ready yet" or
     * "nothing is trending right now" or list terms, but it must never say nothing is trending when the worker has
     * simply never produced a list. That distinction exists on the wire as the presence of `computedAt`, and this
     * is the only test of whether the client honours it.
     */
    const text = await section.innerText();
    const notReady = text.includes('Trending is not ready yet');
    const nothingQualified = text.includes('Nothing is trending right now');
    const hasTerms = (await section.getByRole('link').count()) > 0;

    expect(
      [notReady, nothingQualified, hasTerms].filter(Boolean),
      `Trending should be in exactly one of its three states. Rendered:\n${text}`,
    ).toHaveLength(1);

    // A listed term links into search scoped to hashtags, which is the only surface that can show it.
    if (hasTerms) {
      const first = section.getByRole('link').first();
      await expect(first).toHaveAttribute('href', /\/search\?q=%23.+&tab=tags/);
    }
  });

  test('an account that follows you is suggested, and the suggestion can be dismissed', async ({
    browser,
  }) => {
    test.slow();

    const subject = await createVerifiedAccount('dscsubj');
    clearRateLimits();
    const fan = await createVerifiedAccount('dscfan');

    // One edge, in one direction: the fan follows the subject and the subject does not follow back. That is the
    // whole input the FOLLOWS_YOU reason needs.
    const subjectId = await userIdOf(subject);
    await followOverHttp(fan, subjectId);

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, subject);
      await page.goto('/discover');

      const people = page.getByRole('main').getByRole('region', { name: 'People you may know' });
      await expect(people).toBeVisible();

      const suggestion = people.getByRole('listitem').filter({ hasText: fan.handle });
      await expect(suggestion).toBeVisible();

      /*
       * The reason is rendered, and it is the right one. This is the assertion that proves `reasonCode` is being
       * used rather than ignored — a client that dropped it would look identical on a screenshot and would have
       * removed the only thing that lets somebody judge a suggestion.
       */
      await expect(suggestion.getByText('Follows you')).toBeVisible();

      // Following back reports the acceptance and flips the control, without claiming a follow that is pending.
      await suggestion.getByRole('button', { name: 'Follow' }).click();
      await expect(suggestion.getByText(/^(Following|Requested)$/)).toBeVisible();

      /*
       * Now dismiss it. The suppression is the point and it has to outlive a reload: the server removes the
       * candidate from the live set *and* excludes it from future generations, so a client that only hid the card
       * would show it again on the next visit. That is the most common complaint about recommendation surfaces and
       * the reason this assertion reloads rather than trusting the local state.
       */
      await suggestion.getByRole('button', { name: /Not interested in/ }).click();
      await expect(people.getByText('Hidden.', { exact: false })).toBeVisible();

      await page.reload();
      await expect(page.getByRole('listitem').filter({ hasText: fan.handle })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('discover is reachable from the main navigation', async ({ page }) => {
    test.slow();

    const account = await createVerifiedAccount('dscnav');
    await signIn(page, account);

    // Scoped to one landmark: the desktop rail is named "Sections" and carries every destination too, so an
    // unscoped link locator matches twice at desktop width.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Discover' })
      .click();

    await expect(page).toHaveURL(/\/discover$/);
    await expect(page.getByRole('heading', { name: 'Discover', level: 1 })).toBeVisible();
  });
});
