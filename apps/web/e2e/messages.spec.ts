import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';

/**
 * The messaging surface.
 *
 * <h2>What these tests are for that the API suite cannot cover</h2>
 * `scripts/smoke-messaging.sh` already proves the module works over HTTP — 101 assertions covering
 * idempotent direct creation, the request queue, unsend, receipts, group administration and blocking.
 * None of it exercises a browser, and this repo's history is that the browser is where a different
 * class of defect lives: a nested response shape typed as flat, a cookie flag constant-folded at build
 * time, a revalidation firing before the data it revalidates exists. Five real defects came out of the
 * first Playwright run against surfaces whose API suites were entirely green.
 *
 * So these assert the things that are only true end to end: that a message composed in one browser
 * appears in another, that a stranger's first message is filtered into a request queue and does not
 * reach the inbox, and that the sender cannot tell it was.
 *
 * <h2>Two contexts, not two pages</h2>
 * Each participant needs its own browser context because the session lives in an httpOnly cookie.
 * Two pages in one context share the cookie jar, so the second sign-in would silently replace the
 * first — and every assertion about "the other person" would then be about the same account.
 */

test.describe('messaging', () => {
  test('a signed-out visitor cannot reach the inbox', async ({ page }) => {
    await page.goto('/messages');
    // The gate is the app layout asking the API who the viewer is, not a cookie-presence check in
    // middleware — so this is a real authorization assertion rather than a redirect on a missing cookie.
    await expect(page).toHaveURL(/\/login/);
  });

  test('the inbox is empty for a new account and says so', async ({ page }) => {
    const account = await createVerifiedAccount('msgempty');
    await signIn(page, account);

    await page.goto('/messages');

    await expect(page.getByRole('heading', { name: 'Messages', level: 1 })).toBeVisible();
    // An empty state, not a spinner and not a bare list. A new account genuinely has no
    // conversations, and that is a state the screen has to name rather than render as nothing.
    await expect(page.getByText('No conversations yet.')).toBeVisible();
    // `.first()` because "New message" appears twice on an empty inbox by design — once in the header
    // and once as the empty state's primary action. Either satisfies this assertion; the point is that
    // a new account is offered a way forward rather than shown a dead end.
    await expect(page.getByRole('link', { name: 'New message' }).first()).toBeVisible();
  });

  test('Messages is reachable from the primary navigation', async ({ page }) => {
    const account = await createVerifiedAccount('msgnav');
    await signIn(page, account);

    /*
     * This is the assertion that guards the rule the layout comment states: a nav entry is the most
     * confident possible promise that something exists. The Profile link once shipped before
     * `/u/[handle]` did and 404'd for everybody who clicked it, so following the link and asserting
     * the destination rendered — rather than asserting the link is present — is the point.
     *
     * Scoped to the "Main" landmark, which is the header nav on desktop and the bottom nav on mobile.
     * Both carry that label and only one is in the accessibility tree at any width, so this locator is
     * unambiguous in both projects — which is exactly why the layout was written that way.
     *
     * Note it is *not* scoped to the desktop rail: that rail's `aria-label="Sections"` sits on the
     * `<aside>`, whose role is `complementary`, so it is not a `navigation` landmark at all.
     */
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Messages' })
      .click();

    await expect(page).toHaveURL(/\/messages$/);
    await expect(page.getByRole('heading', { name: 'Messages', level: 1 })).toBeVisible();
  });

  test('two friends can hold a conversation that reaches both inboxes', async ({ browser }) => {
    /*
     * Explicitly slow, rather than left to fail against the 45s default.
     *
     * This test creates two verified accounts (each polling the API log for a verification code),
     * establishes a follow in both directions, and signs in twice through the real form. That is
     * legitimately several times the work of a single-session test, and it timed out on the default
     * budget while every assertion in it was correct — which is the worst kind of red, because it
     * looks like a product defect.
     */
    test.slow();

    const alice = await createVerifiedAccount('msgalice');
    const bob = await createVerifiedAccount('msgbob');

    /*
     * A real friendship, not a mutual follow.
     *
     * This distinction is the difference between the test working and quietly testing something else.
     * `WHO_CAN_MESSAGE` defaults to `FRIENDS_OF_FRIENDS`, and a mutual follow does not satisfy it —
     * following and friendship are genuinely orthogonal relationships in this product. With follows
     * only, Alice's message would be routed to Bob's *request queue* and would correctly never appear in
     * his inbox, so every assertion below would fail while the product was behaving exactly as designed.
     *
     * Established over the API rather than through the UI because the subject here is the conversation,
     * not the friendship buttons, which have their own coverage.
     */
    await befriend(alice, bob);

    const aliceContext = await browser.newContext();
    const bobContext = await browser.newContext();

    try {
      const alicePage = await aliceContext.newPage();
      const bobPage = await bobContext.newPage();

      await signIn(alicePage, alice);
      await signIn(bobPage, bob);

      // Alice opens the conversation from Bob's profile. The Message button is rendered from
      // `ProfileView.canMessage`, so this also asserts that flag is wired and true for a follower.
      await alicePage.goto(`/u/${bob.handle}`);
      await alicePage.getByRole('button', { name: 'Message', exact: true }).click();

      // `openDirect` redirects to the conversation it created or found.
      await alicePage.waitForURL(/\/messages\/[0-9a-f-]{36}$/);

      const first = `hello from alice ${Date.now()}`;
      await alicePage.getByLabel('Write a message').fill(first);
      await alicePage.getByRole('button', { name: 'Send', exact: true }).click();

      // The composer clears only after the server confirms, so an empty box is itself the assertion
      // that the send succeeded rather than that the field was reset optimistically.
      await expect(alicePage.getByLabel('Write a message')).toHaveValue('', { timeout: 15_000 });
      await expect(alicePage.getByText(first)).toBeVisible();

      /*
       * Bob's side. This is the assertion the whole test exists for: the message crossed a process
       * boundary and a second session, rather than being echoed back into the sender's own DOM.
       */
      await bobPage.goto('/messages');
      await expect(bobPage.getByText(first)).toBeVisible({ timeout: 20_000 });

      // The unread badge. Bob has not opened it, so the row must carry a count — conveyed in the
      // row's accessible name as well as visually, which is what this locator checks.
      await expect(bobPage.getByRole('link', { name: /1 unread/ })).toBeVisible();

      await bobPage.getByRole('link', { name: /1 unread/ }).click();
      await bobPage.waitForURL(/\/messages\/[0-9a-f-]{36}$/);
      await expect(bobPage.getByText(first)).toBeVisible();

      const reply = `hello back from bob ${Date.now()}`;
      await bobPage.getByLabel('Write a message').fill(reply);
      await bobPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(bobPage.getByLabel('Write a message')).toHaveValue('', { timeout: 15_000 });

      // Back on Alice's side, reloading rather than waiting for the poller: the poller's interval is
      // deliberately six seconds, and a test that waits it out is a test that is slow for no
      // additional confidence. What matters is that the reply is readable, not how it arrived.
      await alicePage.reload();
      await expect(alicePage.getByText(reply)).toBeVisible({ timeout: 20_000 });

      /*
       * Bob opened the conversation, so Alice's message has been read. Asserted from Alice's side
       * because a read receipt is only ever shown on your own message — and both accounts are new,
       * so neither has changed the reciprocal read-receipt setting away from its default.
       */
      // A regex rather than an exact match: the indicator's element also contains an aria-hidden "·"
      // separator, so its text content is "· read" and an exact match on "read" would never hit.
      await expect(alicePage.getByText(/read$/)).toBeVisible({ timeout: 20_000 });
    } finally {
      await aliceContext.close();
      await bobContext.close();
    }
  });

  test("a stranger's first message becomes a request and is kept out of the inbox", async ({
    browser,
  }) => {
    test.slow();

    const recipient = await createVerifiedAccount('msgrecip');
    const stranger = await createVerifiedAccount('msgstrange');

    /*
     * Deliberately no follow and no friendship, and deliberately no change to either account's privacy
     * settings. The default `WHO_CAN_MESSAGE` is `FRIENDS_OF_FRIENDS`, so an unconnected sender is not
     * admitted — and *that* is exactly what routes the message into a PENDING request rather than an
     * inbox. `MessageService` stores a non-admitted message instead of refusing it, because refusing
     * would tell a spammer they had been filtered and that is a signal to retry from a new account.
     *
     * An earlier version of this test widened the setting to `EVERYONE` first, which made the sender
     * admitted and the message deliver straight to the inbox — so the test failed while asserting
     * correct behaviour about the wrong scenario. Worth recording: the default is the interesting case
     * here, not an obstacle to it.
     */
    const strangerContext = await browser.newContext();
    const recipientContext = await browser.newContext();

    try {
      const strangerPage = await strangerContext.newPage();
      const recipientPage = await recipientContext.newPage();

      await signIn(strangerPage, stranger);
      await signIn(recipientPage, recipient);

      await strangerPage.goto(`/u/${recipient.handle}`);
      await strangerPage.getByRole('button', { name: 'Message', exact: true }).click();
      await strangerPage.waitForURL(/\/messages\/[0-9a-f-]{36}$/);

      const probe = `first contact ${Date.now()}`;
      await strangerPage.getByLabel('Write a message').fill(probe);
      await strangerPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(strangerPage.getByLabel('Write a message')).toHaveValue('', { timeout: 15_000 });

      /*
       * The sender must not be able to tell they were filtered.
       *
       * This is a privacy assertion, not a cosmetic one: a sender who can tell will try another way
       * in — a second account, a mention, a comment. The server withholds it (`delivered` is dropped
       * in the action layer rather than passed to a component) and this asserts the UI does not
       * reintroduce it by any other route.
       */
      await expect(strangerPage.getByText(probe)).toBeVisible();
      await expect(strangerPage.getByText(/message request/i)).toHaveCount(0);
      await expect(strangerPage.getByText(/not delivered|pending|filtered/i)).toHaveCount(0);

      // The recipient's inbox must not contain it. An incoming pending request is routed to the
      // requests screen and counted in the banner instead.
      await recipientPage.goto('/messages');
      await expect(recipientPage.getByText(probe)).toHaveCount(0);
      await expect(recipientPage.getByRole('link', { name: /message request/i })).toBeVisible({
        timeout: 20_000,
      });

      // And it is readable on the requests screen, because the decision cannot be made without
      // seeing what was said.
      await recipientPage.getByRole('link', { name: /message request/i }).click();
      await expect(recipientPage).toHaveURL(/\/messages\/requests$/);
      await expect(recipientPage.getByText(probe)).toBeVisible();

      /*
       * Accepting releases the backlog and lands the recipient in the conversation.
       *
       * Asserting the navigation rather than an in-place "Accepted" label, because an in-place label
       * provably cannot survive here: the accept action revalidates `/messages/requests`, and a Server
       * Action that revalidates its own route makes Next re-render that route as part of the response —
       * so the row unmounts and takes any confirmation with it. Landing in the conversation is both the
       * observable outcome and the one the user wanted.
       */
      await recipientPage.getByRole('button', { name: 'Accept and reply' }).click();
      await recipientPage.waitForURL(/\/messages\/[0-9a-f-]{36}$/, { timeout: 20_000 });

      // The composer replaces the accept/decline pair once the request is accepted — replying is what
      // accepting means, so this is the assertion that the decision actually took effect.
      await expect(recipientPage.getByLabel('Write a message')).toBeVisible({ timeout: 20_000 });
      await expect(recipientPage.getByText(probe)).toBeVisible();

      // And it is now an ordinary conversation in the inbox rather than a queued request.
      await recipientPage.goto('/messages');
      await expect(recipientPage.getByText(probe)).toBeVisible({ timeout: 20_000 });
    } finally {
      await strangerContext.close();
      await recipientContext.close();
    }
  });

  test('a conversation the viewer is not a member of is not found', async ({ page }) => {
    const account = await createVerifiedAccount('msg404');
    await signIn(page, account);

    /*
     * A well-formed id that names no conversation this account belongs to. The server answers 404
     * rather than 403 for both cases deliberately — confirming a conversation exists but is not yours
     * reveals who talks to whom — so the page must render not-found and never a "forbidden" state.
     */
    await page.goto('/messages/00000000-0000-0000-0000-000000000000');
    await expect(page.getByText(/not found|404/i).first()).toBeVisible();
    await expect(page.getByText(/forbidden|not allowed|permission/i)).toHaveCount(0);
  });
});

/**
 * Makes two accounts friends, over the API.
 *
 * A friendship rather than a follow, because `WHO_CAN_MESSAGE` defaults to `FRIENDS_OF_FRIENDS` and a
 * follow does not satisfy that. Uses the same client headers the app sends, because the server enforces
 * a minimum-version policy from them.
 */
async function befriend(
  a: { handle: string; email: string; password: string },
  b: { handle: string; email: string; password: string },
): Promise<void> {
  const aToken = await tokenFor(a);
  const bToken = await tokenFor(b);
  const bId = await userIdFor(bToken);

  clearRateLimits();
  const sent = await fetch(`${API_URL}/api/v1/graph/friend-requests/${bId}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${aToken}`, 'X-Nexora-Platform': 'web' },
  });
  if (!sent.ok) {
    throw new Error(`Friend request failed: ${sent.status} ${await sent.text()}`);
  }

  // `requestId`, not `id`. Reading the wrong one yields an empty path segment, a 400, and a cascade of
  // failures that all look like an unrelated bug — which is exactly what happened in
  // scripts/smoke-communities.sh, per TODO.md.
  const body = (await sent.json()) as { requestId?: string; state?: string };
  if (!body.requestId) {
    throw new Error('No requestId on the friend-request response');
  }

  // `ACCEPTED` already means the other side had requested first and this call completed the friendship,
  // so there is nothing left to accept.
  if (body.state === 'ACCEPTED') {
    return;
  }

  clearRateLimits();
  const accepted = await fetch(`${API_URL}/api/v1/graph/friend-requests/${body.requestId}/accept`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bToken}`, 'X-Nexora-Platform': 'web' },
  });
  if (!accepted.ok) {
    throw new Error(
      `Accepting the friend request failed: ${accepted.status} ${await accepted.text()}`,
    );
  }
}

async function tokenFor(account: { email: string; password: string }): Promise<string> {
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
  // Nested under `tokens`, not flat. This is the exact shape that was once typed wrongly and wrote an
  // empty cookie while reporting a successful sign-in.
  const body = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = body.tokens?.accessToken;
  if (!token) {
    throw new Error(`No access token in the login response for ${account.email}`);
  }
  return token;
}

async function userIdFor(token: string): Promise<string> {
  const response = await fetch(`${API_URL}/api/v1/users/me`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Nexora-Platform': 'web' },
  });
  if (!response.ok) {
    throw new Error(`Could not read own profile: ${response.status}`);
  }
  const body = (await response.json()) as { userId?: string };
  if (!body.userId) {
    throw new Error('No userId on the profile response');
  }
  return body.userId;
}
