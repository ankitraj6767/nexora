import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { gradientPng } from './helpers/png';
import { befriend, tokenFor } from './helpers/graph';
import { apiAs, eventually } from './helpers/api';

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

    // Assert the empty inbox inside the main route, not in any transient copy outside it.
    const inbox = page.locator('main#main').getByRole('region', { name: 'Messages', exact: true });
    await expect(inbox.getByRole('heading', { name: 'Messages', level: 1 })).toBeVisible();
    const empty = inbox.getByText('No conversations yet.', { exact: true });
    await expect(empty).toHaveCount(1);
    await expect(empty).toBeVisible();
    // The header and empty card both offer this action; only count links in the destination inbox.
    await expect(
      inbox.getByRole('link', { name: 'New message', exact: true }).first(),
    ).toBeVisible();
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
      const ownFirst = alicePage
        .locator('main#main')
        .getByRole('listitem')
        .filter({
          has: alicePage.getByText(first, { exact: true }),
        });
      const accepted = ownFirst.locator('[data-message-send-state="sent"]');
      await expect(accepted).toHaveCount(1);
      await expect(accepted).toContainText('Sent');
      await expect(accepted).toHaveAttribute(
        'title',
        'Accepted by the service; this is not a delivery receipt.',
      );
      await expect(ownFirst.getByText('Delivered', { exact: true })).toHaveCount(0);

      /*
       * Bob's side. This is the assertion the whole test exists for: the message crossed a process
       * boundary and a second session, rather than being echoed back into the sender's own DOM.
       */
      await bobPage.goto('/messages');
      // Require the exact persisted preview on the unread inbox row, not text from a hidden tree.
      const unread = bobPage
        .getByRole('main')
        .getByRole('link', { name: /1 unread/ })
        .filter({
          has: bobPage.getByText(first, { exact: true }),
        });
      await expect(unread).toBeVisible({ timeout: 20_000 });
      await unread.click();
      await bobPage.waitForURL(/\/messages\/[0-9a-f-]{36}$/);
      await expect(bobPage.getByText(first)).toBeVisible();
      const receivedFirst = bobPage
        .locator('main#main')
        .getByRole('listitem')
        .filter({
          has: bobPage.getByText(first, { exact: true }),
        });
      await expect(receivedFirst.locator('[data-message-send-state]')).toHaveCount(0);

      const reply = `hello back from bob ${Date.now()}`;
      await bobPage.getByLabel('Write a message').fill(reply);
      await bobPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(bobPage.getByLabel('Write a message')).toHaveValue('', { timeout: 15_000 });

      // Back on Alice's side, reloading rather than waiting for the poller: the poller's interval is
      // deliberately six seconds, and a test that waits it out is a test that is slow for no
      // additional confidence. What matters is that the reply is readable, not how it arrived.
      await alicePage.reload();
      const thread = alicePage.getByRole('main');
      await expect(
        thread.getByRole('listitem').getByText(reply, { exact: true }).filter({ visible: true }),
      ).toBeVisible({ timeout: 20_000 });

      /*
       * Bob opened the conversation, so Alice's message has been read. Asserted from Alice's side
       * because a read receipt is only ever shown on your own message — and both accounts are new,
       * so neither has changed the reciprocal read-receipt setting away from its default.
       */
      // A regex rather than an exact match: the indicator's element also contains an aria-hidden "·"
      // separator, so its text content is "· read" and an exact match on "read" would never hit.
      const sent = thread.getByRole('listitem').filter({
        has: alicePage.getByText(first, { exact: true }),
      });
      await expect(sent.getByText(/read$/).filter({ visible: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(sent.locator('[data-message-send-state="read"]')).toHaveCount(1);
      await expect(sent.locator('[data-message-send-state="sent"]')).toHaveCount(0);

      // Use the same real conversation after changing the account locale. Both the visible time
      // and its exact hover timestamp should follow the saved preference.
      const conversationPath = new URL(alicePage.url()).pathname;
      await alicePage.goto('/settings/language');
      const languageMain = alicePage.locator('main#main');
      const locale = languageMain.getByLabel('Language', { exact: true });
      await expect(locale).toHaveCount(1);
      await expect(
        alicePage.getByLabel('Language', { exact: true }).filter({ visible: true }),
      ).toHaveCount(1);
      await expect(locale).toBeEnabled();
      await locale.selectOption('hi-IN');
      await expect(locale).toHaveValue('hi-IN');
      const saveLocale = languageMain.getByRole('button', { name: /^save$/i });
      await expect(saveLocale).toBeEnabled();
      await saveLocale.click();
      await expect(alicePage.locator('html')).toHaveAttribute('lang', 'hi', { timeout: 15_000 });

      const localizedText = /\p{Script=Devanagari}/u;
      await alicePage.goto('/messages');
      const inboxTime = alicePage
        .getByRole('main')
        .locator('a[href="' + conversationPath + '"]')
        .filter({ hasText: reply })
        .locator('time');
      await expect(inboxTime).toHaveText(localizedText);
      await expect(inboxTime).toHaveAttribute('title', localizedText);

      await alicePage.goto(conversationPath);
      const replyTime = alicePage
        .getByRole('main')
        .getByRole('listitem')
        .filter({ has: alicePage.getByText(reply, { exact: true }) })
        .locator('time');
      await expect(replyTime).toHaveText(localizedText);
      await expect(replyTime).toHaveAttribute('title', localizedText);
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
      await expect(
        strangerPage.locator('main#main').getByText(probe, { exact: true }),
      ).toBeVisible();
      await expect(strangerPage.locator('main#main').getByText(probe, { exact: true })).toHaveCount(
        1,
      );
      const ownContact = strangerPage
        .locator('main#main')
        .getByRole('listitem')
        .filter({
          has: strangerPage.getByText(probe, { exact: true }),
        });
      const acceptedContact = ownContact.locator('[data-message-send-state="sent"]');
      await expect(acceptedContact).toHaveCount(1);
      await expect(acceptedContact).toContainText('Sent');
      await expect(acceptedContact).toHaveAttribute(
        'title',
        'Accepted by the service; this is not a delivery receipt.',
      );
      await expect(ownContact.getByText('Delivered', { exact: true })).toHaveCount(0);
      const senderToken = await tokenFor(stranger);
      const senderConversation = new URL(strangerPage.url()).pathname.split('/').at(-1);
      expect(senderConversation).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
      const realMessages = await apiAs<{ id: string; body?: string; clientId?: string }[]>(
        senderToken,
        'GET',
        `/api/v1/conversations/${senderConversation}/messages?limit=50`,
      );
      const confirmed = realMessages.filter(({ body }) => body === probe);
      expect(confirmed).toHaveLength(1);
      expect(confirmed[0]?.clientId).toBeTruthy();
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
      type Notice = { id: string; category: string; targetId?: string };
      const recipientToken = await tokenFor(recipient);
      const strangerToken = await tokenFor(stranger);
      const pendingConversation = new URL(strangerPage.url()).pathname.split('/').at(-1);
      // Pending first contact is not announced to either account through notifications.
      const notices = (token: string) =>
        apiAs<Notice[]>(token, 'GET', '/api/v1/notifications?limit=30');
      for (const token of [recipientToken, strangerToken]) {
        expect(
          (await notices(token)).filter(
            (row) =>
              row.targetId === pendingConversation &&
              ['MESSAGE', 'MESSAGE_REQUEST_ACCEPTED'].includes(row.category),
          ),
        ).toEqual([]);
      }

      /*
       * Accepting releases the backlog and lands the recipient in the conversation.
       *
       * Assert navigation and the conversation itself. A confirmation left in the requests list
       * would not show that the recipient can now read the conversation and reply.
       */
      await recipientPage.getByRole('button', { name: 'Accept and reply' }).click();
      await recipientPage.waitForURL(/\/messages\/[0-9a-f-]{36}$/, { timeout: 20_000 });
      const acceptedPath = new URL(recipientPage.url()).pathname;

      // The composer replaces the accept/decline pair once the request is accepted — replying is what
      // accepting means, so this is the assertion that the decision actually took effect.
      const acceptedConversation = recipientPage.getByRole('main');
      await expect(acceptedConversation.getByLabel('Write a message')).toBeVisible({
        timeout: 20_000,
      });
      // Next can stream a hidden copy outside the main landmark during initial navigation.
      // Keep the assertion strict inside the rendered conversation, including duplicate bubbles.
      const releasedMessage = acceptedConversation.getByText(probe, { exact: true });
      await expect(releasedMessage).toHaveCount(1);
      await expect(releasedMessage).toBeVisible();

      // The accepted conversation is now in the inbox. Scope to its actual row in the main
      // landmark so a duplicate preview in Next's hidden streaming container cannot match.
      await recipientPage.goto('/messages');
      const acceptedRow = recipientPage.getByRole('main').locator(`a[href="${acceptedPath}"]`);
      await expect(acceptedRow.getByText(probe, { exact: true })).toBeVisible({ timeout: 20_000 });
      // The real accepted event is addressed to the requester; no message body or pending-state
      // disclosure appears in the notification, and its canonical link opens only their own chat.
      const acceptedId = acceptedPath.split('/').at(-1);
      const notification = await eventually(
        async () =>
          (await notices(strangerToken)).find(
            (row) => row.category === 'MESSAGE_REQUEST_ACCEPTED' && row.targetId === acceptedId,
          ),
        { timeoutMs: 30_000 },
      );
      await strangerPage.goto('/notifications');
      const notice = strangerPage
        .getByRole('main')
        .locator(`li[data-track-id="${notification.id}"]`);
      await expect(
        notice.getByText(`${recipient.displayName} accepted your message request`, { exact: true }),
      ).toBeVisible();
      await expect(notice.getByText(probe, { exact: true })).toHaveCount(0);
      const open = notice.getByRole('link', { name: 'Open chat', exact: true });
      await expect(open).toHaveAttribute('href', acceptedPath);
      await open.click();
      await expect(strangerPage).toHaveURL(new RegExp(acceptedPath + '$'));
      await expect(strangerPage.getByLabel('Write a message')).toBeVisible();
    } finally {
      await strangerContext.close();
      await recipientContext.close();
    }
  });

  for (const surface of ['tray', 'conversation'] as const) {
    test(
      'declining a first-contact request from the ' + surface + ' is durable and silent',
      async ({ page }) => {
        test.skip(
          Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
            !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
          'Uses only disposable local API accounts',
        );
        test.slow();
        const recipient = await createVerifiedAccount('declinerecip');
        const stranger = await createVerifiedAccount('declinesender');
        const recipientToken = await tokenFor(recipient);
        const strangerToken = await tokenFor(stranger);
        const me = await apiAs<{ userId: string }>(recipientToken, 'GET', '/api/v1/users/me');
        const conversation = await apiAs<{ id: string }>(
          strangerToken,
          'POST',
          '/api/v1/conversations/direct',
          { userId: me.userId },
        );
        const probe = 'decline witness ' + conversation.id;
        await apiAs(strangerToken, 'POST', `/api/v1/conversations/${conversation.id}/messages`, {
          body: probe,
        });
        const requests = () =>
          apiAs<{ id: string; request: { requestId: string; state: string } }[]>(
            recipientToken,
            'GET',
            '/api/v1/message-requests',
          );
        expect((await requests()).find((row) => row.id === conversation.id)?.request.state).toBe(
          'PENDING',
        );

        await signIn(page, recipient);
        await page.goto(surface === 'tray' ? '/messages/requests' : `/messages/${conversation.id}`);
        const main = page.getByRole('main');
        await expect(main.getByText(probe, { exact: true })).toBeVisible();
        await main.getByRole('button', { name: 'Decline', exact: true }).click();
        await main
          .getByRole('button', {
            name: surface === 'tray' ? 'Yes, decline' : 'Decline',
            exact: true,
          })
          .click();
        if (surface === 'conversation') await expect(page).toHaveURL(/\/messages$/);
        else await expect(page).toHaveURL(/\/messages\/requests$/);
        if (surface === 'tray')
          await expect(main.getByText('No message requests.', { exact: true })).toBeVisible();
        await page.goto('/messages/requests');
        await expect(main.getByText('No message requests.', { exact: true })).toBeVisible();
        await expect(main.getByText(probe, { exact: true })).toHaveCount(0);
        expect((await requests()).some((row) => row.id === conversation.id)).toBe(false);
        const notices = await apiAs<{ category: string; targetId?: string }[]>(
          strangerToken,
          'GET',
          '/api/v1/notifications?limit=30',
        );
        expect(notices.filter((notice) => notice.targetId === conversation.id)).toEqual([]);
      },
    );
  }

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

test.describe('message photos and reactions', () => {
  test('a photo is sent and seen by the recipient, who reacts to it', async ({ browser }) => {
    test.slow();
    const [alice, bob] = await test.step(
      'Create and connect two distinct accounts',
      async () => {
        const sender = await createVerifiedAccount('msgpica');
        const recipient = await createVerifiedAccount('msgpicb');
        await befriend(sender, recipient);
        return [sender, recipient] as const;
      },
      { timeout: 15_000 },
    );

    const aliceContext = await browser.newContext();
    const bobContext = await browser.newContext();
    try {
      const alicePage = await aliceContext.newPage();
      const bobPage = await bobContext.newPage();
      await test.step(
        'Sign in as sender and recipient in separate sessions',
        async () => {
          // Sign in sequentially: the account helper clears the shared test rate limiter.
          await signIn(alicePage, alice);
          await signIn(bobPage, bob);
        },
        { timeout: 16_000 },
      );

      const conversationUrl = await test.step(
        'Open the exact direct conversation',
        async () => {
          await alicePage.goto(`/u/${bob.handle}`, { timeout: 8_000 });
          await alicePage
            .getByRole('main')
            .getByRole('button', { name: 'Message', exact: true })
            .click({
              timeout: 8_000,
            });
          await alicePage.waitForURL(/\/messages\/[0-9a-f-]{36}$/, { timeout: 8_000 });
          return alicePage.url();
        },
        { timeout: 13_000 },
      );

      await test.step(
        'Upload the image and submit the composed message',
        async () => {
          const composer = alicePage.getByRole('main');
          await composer.getByLabel('Attach a photo', { exact: true }).setInputFiles(
            {
              name: 'hello.png',
              mimeType: 'image/png',
              buffer: gradientPng(480, 320),
            },
            { timeout: 8_000 },
          );
          const send = composer.getByRole('button', { name: 'Send', exact: true });
          await expect(send).toBeEnabled({ timeout: 25_000 });
          await composer
            .getByLabel('Description of photo 1', { exact: true })
            .fill('A test gradient');
          await send.click({ timeout: 6_000 });
          await expect(composer.getByRole('list', { name: 'Attached photos' })).toHaveCount(0, {
            timeout: 12_000,
          });
        },
        { timeout: 31_000 },
      );

      const photoOn = (page: typeof bobPage) =>
        page.getByRole('main').getByRole('img', { name: 'A test gradient', exact: true });
      const messageOn = (page: typeof bobPage) =>
        page
          .getByRole('main')
          .getByRole('listitem')
          .filter({
            has: page.getByRole('img', { name: 'A test gradient', exact: true }),
          });

      await test.step(
        'Recipient opens and decodes the exact signed image',
        async () => {
          await bobPage.goto(conversationUrl, { timeout: 6_000, waitUntil: 'domcontentloaded' });
          const photo = photoOn(bobPage);
          let firstRead = true;
          // The real worker may still be processing; poll only this authorized conversation.
          await expect(async () => {
            if (!firstRead) await bobPage.reload({ timeout: 5_000, waitUntil: 'domcontentloaded' });
            firstRead = false;
            await expect(photo).toBeVisible({ timeout: 2_000 });
            await photo.scrollIntoViewIfNeeded({ timeout: 2_000 });
            expect(
              await photo.evaluate(
                (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
                undefined,
                { timeout: 2_000 },
              ),
            ).toBe(true);
          }).toPass({ timeout: 20_000 });
        },
        { timeout: 27_000 },
      );

      await test.step(
        'React to that exact message and verify both participants can read it back',
        async () => {
          const message = messageOn(bobPage);
          await message.getByRole('button', { name: 'React to message', exact: true }).click({
            timeout: 6_000,
          });
          // Register before the click and wait for the server action, not just optimistic UI.
          const [saved] = await Promise.all([
            bobPage.waitForResponse(
              (response) =>
                response.url() === conversationUrl &&
                response.request().method() === 'POST' &&
                response.request().headers()['next-action'] !== undefined,
              { timeout: 8_000 },
            ),
            message.getByRole('button', { name: 'Love', exact: true }).click({ timeout: 6_000 }),
          ]);
          expect(saved.ok()).toBe(true);
          await expect(message.getByText(/1 reaction/)).toBeVisible({ timeout: 6_000 });

          await bobPage.reload({ timeout: 8_000 });
          await expect(messageOn(bobPage).getByText(/1 reaction/)).toBeVisible({ timeout: 6_000 });
          await alicePage.reload({ timeout: 8_000 });
          await expect(messageOn(alicePage).getByText(/1 reaction/)).toBeVisible({
            timeout: 6_000,
          });
        },
        { timeout: 25_000 },
      );
    } finally {
      await Promise.allSettled([aliceContext.close(), bobContext.close()]);
    }
  });
});
