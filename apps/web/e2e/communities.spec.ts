import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import type { TestAccount } from './helpers/account';

/**
 * The communities surface.
 *
 * <h2>What these tests exist for</h2>
 * `scripts/smoke-communities.sh` already asserts 154 properties of this module over HTTP. The reason to test it
 * again through a browser is that the three-way visibility rule is a property a **UI can contradict one case at a
 * time** while every API assertion stays green: a client that renders a "Members only" panel where the server
 * returned a 404, or that links to a roster it will be refused, has broken the rule without the server ever
 * behaving differently.
 *
 * So the assertions below are deliberately about what a person can *see*, not about status codes:
 *
 *   - a `PRIVATE` community must be indistinguishable from one that does not exist;
 *   - a `RESTRICTED` community must publish its name, description and rules while withholding its roster;
 *   - a `PUBLIC` community must show everything.
 *
 * The middle case is the one worth the most: getting it uniform in either direction breaks something real. Hidden
 * behind a 404 and its own join button becomes undiscoverable; shown fully and membership protects nothing.
 *
 * <h2>Rule numbering</h2>
 * There is also a test that rules keep their numbers after one is removed. That is a server guarantee whose whole
 * purpose is client-visible — past moderation decisions cite rules by position — and the natural way to render a
 * list of rules (an `<ol>`) silently violates it.
 */

test.describe('communities', () => {
  test('a signed-out visitor cannot reach communities', async ({ page }) => {
    await page.goto('/communities');
    await expect(page).toHaveURL(/\/login/);
  });

  test('creating a community makes you its owner', async ({ page }) => {
    test.slow();

    const account = await createVerifiedAccount('cmowner');
    await signIn(page, account);

    const slug = uniqueSlug('owned');

    await page.goto('/communities/new');
    await page.getByLabel('Name', { exact: true }).fill('Owner Test Community');
    await page.getByLabel('Address', { exact: true }).fill(slug);
    await page.getByLabel('Description (optional)').fill('A community for testing ownership.');
    await page.getByRole('button', { name: 'Create community' }).click();

    // The action redirects to the new community on success.
    await page.waitForURL(new RegExp(`/c/${slug}$`), { timeout: 30_000 });

    await expect(
      page.getByRole('heading', { name: 'Owner Test Community', level: 1 }),
    ).toBeVisible();
    await expect(page.getByText('You are a owner')).toBeVisible();

    /*
     * Owner-only surfaces are linked, and the settings page renders rather than refusing.
     *
     * Scoped to the community's own management nav: "Settings" is also a global destination, and at desktop width
     * both the header nav and the rail render it, so an unscoped locator matches three elements. The landmark
     * exists precisely so this can be addressed unambiguously.
     */
    await page
      .getByRole('navigation', { name: 'Community management' })
      .getByRole('link', { name: 'Settings' })
      .click();
    await expect(page).toHaveURL(new RegExp(`/c/${slug}/manage$`));
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    // The address is stated as permanent rather than offered as an editable field.
    await expect(page.getByText('A community’s address is permanent.')).toBeVisible();
  });

  test('a PUBLIC community shows its members and announcements to a non-member', async ({
    browser,
  }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmpubown');
    const stranger = await createVerifiedAccount('cmpubstr');
    const slug = uniqueSlug('public');

    const community = await createCommunity(owner, {
      slug,
      name: 'Public Test Community',
      description: 'Everybody can see this.',
      visibility: 'PUBLIC',
    });
    await addRule(owner, community.id, 'Be kind', 'The first rule.');

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, stranger);
      await page.goto(`/c/${slug}`);

      await expect(
        page.getByRole('heading', { name: 'Public Test Community', level: 1 }),
      ).toBeVisible();
      await expect(page.getByText('Everybody can see this.')).toBeVisible();

      // Contents are readable: the members section renders rather than the members-only panel.
      await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Members only' })).toHaveCount(0);

      // Rules are readable, as they are at every visibility level.
      await expect(page.getByText('Be kind')).toBeVisible();

      // A non-member of a public community joins immediately rather than asking.
      await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('a RESTRICTED community publishes its shell and withholds its roster', async ({
    browser,
  }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmresown');
    const stranger = await createVerifiedAccount('cmresstr');
    const slug = uniqueSlug('restricted');

    const community = await createCommunity(owner, {
      slug,
      name: 'Restricted Test Community',
      description: 'The shell of this is public on purpose.',
      visibility: 'RESTRICTED',
    });
    await addRule(owner, community.id, 'Read the rules first', 'Visible to non-members.');

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, stranger);
      await page.goto(`/c/${slug}`);

      /*
       * The published half. This is the assertion that stops somebody "fixing" a restricted community by hiding it
       * behind a 404: its name, description and rules are public *so that* a stranger can decide whether to join,
       * and its join button has to be reachable for the community to grow at all.
       */
      await expect(
        page.getByRole('heading', { name: 'Restricted Test Community', level: 1 }),
      ).toBeVisible();
      await expect(page.getByText('The shell of this is public on purpose.')).toBeVisible();
      await expect(page.getByText('Read the rules first')).toBeVisible();

      // The withheld half, rendered as an explanation rather than an error.
      await expect(page.getByRole('heading', { name: 'Members only' })).toBeVisible();
      // The roster preview must be absent — the page must not have requested it and rendered a partial list.
      await expect(page.getByRole('link', { name: 'See all' })).toHaveCount(0);

      // And going straight to the roster URL is refused with the same explanation, not a crash. A link can be
      // shared, bookmarked, or followed after leaving, so the 403 has to be handled rather than merely avoided.
      await page.goto(`/c/${slug}/members`);
      await expect(page.getByText('Members are visible to members')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('a PRIVATE community is indistinguishable from one that does not exist', async ({
    browser,
  }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmprvown');
    const stranger = await createVerifiedAccount('cmprvstr');
    const slug = uniqueSlug('private');

    await createCommunity(owner, {
      slug,
      name: 'Private Test Community',
      description: 'Nobody outside should learn this exists.',
      visibility: 'PRIVATE',
    });

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, stranger);

      /*
       * The whole point of this test. A 403 here — or any page that says "this community is private" — would
       * confirm the community exists, and for a private support group that confirmation *is* the harm.
       *
       * Asserted by comparing against a slug that was never registered: both must produce the same thing. That
       * comparison is stronger than asserting "404", because it catches a page that 404s with a distinguishable
       * message.
       */
      await page.goto(`/c/${slug}`);
      const privateBody = await page.locator('body').innerText();

      await page.goto(`/c/${uniqueSlug('never-registered')}`);
      const absentBody = await page.locator('body').innerText();

      expect(privateBody).toBe(absentBody);

      // And neither leaks the name anywhere on the page.
      expect(privateBody).not.toContain('Private Test Community');
      expect(privateBody).not.toContain('Nobody outside should learn this exists');
    } finally {
      await context.close();
    }
  });

  test('joining a public community makes the viewer a member', async ({ browser }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmjoinown');
    const joiner = await createVerifiedAccount('cmjoiner');
    const slug = uniqueSlug('joinable');

    await createCommunity(owner, {
      slug,
      name: 'Joinable Test Community',
      visibility: 'PUBLIC',
    });

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, joiner);
      await page.goto(`/c/${slug}`);

      await page.getByRole('button', { name: 'Join', exact: true }).click();

      // The outcome comes from the server's `state`, not from the button's label. "You are in." is what a
      // `JOINED` response renders; an approval-gated community would say something different from the same click.
      await expect(page.getByText('You are in.')).toBeVisible({ timeout: 20_000 });

      await page.reload();
      await expect(page.getByText('You are a member')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('an approval-gated community queues the request instead of admitting', async ({
    browser,
  }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmapprown');
    const applicant = await createVerifiedAccount('cmapplic');
    const slug = uniqueSlug('gated');

    await createCommunity(owner, {
      slug,
      name: 'Gated Test Community',
      visibility: 'PUBLIC',
      approvalRequired: true,
    });

    const applicantContext = await browser.newContext();
    const ownerContext = await browser.newContext();
    try {
      const applicantPage = await applicantContext.newPage();
      await signIn(applicantPage, applicant);
      await applicantPage.goto(`/c/${slug}`);

      // The label differs, and so does the outcome — both driven by `approvalRequired`, but the outcome is the
      // server's word rather than an inference from the label.
      await applicantPage.getByRole('button', { name: 'Ask to join' }).click();
      await expect(
        applicantPage.getByText('Request sent. A moderator will review it.'),
      ).toBeVisible({ timeout: 20_000 });

      // The moderator sees it in the queue and can approve it.
      const ownerPage = await ownerContext.newPage();
      await signIn(ownerPage, owner);
      await ownerPage.goto(`/c/${slug}/moderation`);

      await expect(ownerPage.getByRole('heading', { name: 'Join requests' })).toBeVisible();
      await expect(ownerPage.getByText(`@${applicant.handle}`)).toBeVisible({ timeout: 20_000 });

      await ownerPage.getByRole('button', { name: 'Approve' }).click();

      // The row leaves the queue. Asserted by the applicant's handle disappearing rather than by a confirmation,
      // because the action revalidates this route and the row unmounts as part of the response.
      await expect(ownerPage.getByText(`@${applicant.handle}`)).toHaveCount(0, { timeout: 20_000 });

      // And the applicant is now a member.
      await applicantPage.reload();
      await expect(applicantPage.getByText('You are a member')).toBeVisible({ timeout: 20_000 });
    } finally {
      await applicantContext.close();
      await ownerContext.close();
    }
  });

  test('rules keep their numbers after one is removed', async ({ page }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmrules');
    const slug = uniqueSlug('rules');

    const community = await createCommunity(owner, {
      slug,
      name: 'Rules Test Community',
      visibility: 'PUBLIC',
    });
    await addRule(owner, community.id, 'First rule');
    await addRule(owner, community.id, 'Second rule');
    await addRule(owner, community.id, 'Third rule');

    await signIn(page, owner);
    await page.goto(`/c/${slug}/manage`);

    // Remove the middle one.
    await page.getByRole('button', { name: /Remove rule 2, Second rule/ }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText('Second rule')).toHaveCount(0, { timeout: 20_000 });

    /*
     * The assertion this test exists for: the third rule is still numbered 3, not renumbered to 2.
     *
     * Past moderation decisions cite rules by position, so renumbering would make a decision that said "removed
     * under rule 3" point at a different rule. The natural way to render a rules list — an <ol> with its own
     * counter — would silently produce 1, 2 here and contradict the server, which is why the markup uses explicit
     * numbers from `sortOrder`.
     *
     * Asserted via the accessible name, which carries "Rule 3:" from the sr-only span, so this checks the number a
     * screen-reader user is told as well as the one on screen.
     */
    await page.goto(`/c/${slug}`);
    await expect(page.getByRole('heading', { name: 'Rule 1: First rule' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Rule 3: Third rule' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Rule 2: Third rule' })).toHaveCount(0);
  });

  test('a member who is not a moderator is refused the moderation tools', async ({ browser }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmmodown');
    const member = await createVerifiedAccount('cmplain');
    const slug = uniqueSlug('modgate');

    const community = await createCommunity(owner, {
      slug,
      name: 'Moderation Gate Community',
      visibility: 'PUBLIC',
    });
    await joinCommunity(member, community.id);

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, member);

      // A plain member is not offered the management nav at all.
      await page.goto(`/c/${slug}`);
      await expect(page.getByText('You are a member')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Moderation' })).toHaveCount(0);

      /*
       * And following the URL directly is refused with an explanation rather than a 404. The server uses 403 here
       * deliberately — a member already knows the community exists, so hiding it from them would be incoherent —
       * and this asserts the client honours that distinction instead of collapsing it into "not found".
       */
      await page.goto(`/c/${slug}/moderation`);
      await expect(page.getByText('Moderation tools are for moderators')).toBeVisible();

      await page.goto(`/c/${slug}/manage`);
      await expect(page.getByText('Only the owner can change settings')).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------- helpers

/**
 * A slug unique to this run.
 *
 * Community slugs are permanent and never released, even when a community is closed — so a fixed slug would work
 * once and then fail every subsequent run with `SLUG_TAKEN`, against a long-lived development database. The same
 * hazard `smoke-communities.sh` documents for its own fixtures.
 */
function uniqueSlug(prefix: string): string {
  const unique = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  return `${prefix}-${unique}`.toLowerCase().slice(0, 58);
}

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

/**
 * Creates a community over the API.
 *
 * Fixtures are built through the API rather than the UI so that a test about the *visibility rule* does not also
 * depend on the creation form — a broken form would otherwise fail every test in this file and obscure which
 * behaviour actually regressed. The one test whose subject *is* creation drives the form.
 */
async function createCommunity(
  owner: TestAccount,
  input: {
    slug: string;
    name: string;
    description?: string;
    visibility: 'PUBLIC' | 'RESTRICTED' | 'PRIVATE';
    approvalRequired?: boolean;
  },
): Promise<{ id: string; slug: string }> {
  const token = await tokenFor(owner);
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/communities`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
    },
    body: JSON.stringify({
      slug: input.slug,
      name: input.name,
      description: input.description,
      visibility: input.visibility,
      approvalRequired: input.approvalRequired ?? false,
    }),
  });
  if (response.status !== 201) {
    throw new Error(`Creating community failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { id?: string; slug?: string };
  if (!body.id || !body.slug) {
    throw new Error('No id or slug on the created community');
  }
  return { id: body.id, slug: body.slug };
}

async function addRule(
  owner: TestAccount,
  communityId: string,
  title: string,
  description?: string,
): Promise<void> {
  const token = await tokenFor(owner);
  const response = await fetch(`${API_URL}/api/v1/communities/${communityId}/rules`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
    },
    body: JSON.stringify({ title, description }),
  });
  if (response.status !== 201) {
    throw new Error(`Adding a rule failed: ${response.status} ${await response.text()}`);
  }
}

async function joinCommunity(account: TestAccount, communityId: string): Promise<void> {
  const token = await tokenFor(account);
  const response = await fetch(`${API_URL}/api/v1/communities/${communityId}/join`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'X-Nexora-Platform': 'web' },
  });
  if (!response.ok) {
    throw new Error(`Joining failed: ${response.status} ${await response.text()}`);
  }
}
