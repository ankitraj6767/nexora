import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import type { TestAccount } from './helpers/account';
import { apiAs } from './helpers/api';

/**
 * The events surface.
 *
 * <h2>What these tests exist for</h2>
 * `scripts/smoke-events.sh` already asserts 146 properties of this module over HTTP, so re-asserting status codes
 * here would add nothing. What a browser can check and a shell suite cannot is whether the **UI contradicts a
 * rule the server is still enforcing correctly** — and events has three rules that are unusually easy to
 * contradict one case at a time:
 *
 *   - **The joining link is withheld until somebody commits.** The server sends `onlineUrl` only to a manager or
 *     a viewer whose answer is exactly `GOING`. A client that revealed it optimistically, or kept rendering a
 *     stale copy after the answer changed to "can't go", would leak it while every API assertion stayed green.
 *     This is the test that earns its place most.
 *   - **A cancelled event stays readable and stops accepting answers.** The natural implementations are both
 *     wrong: hiding it tells the people who were going nothing, and leaving the RSVP buttons in place gives them
 *     a control that 400s.
 *   - **`PRIVATE` means invited, not hidden-from-everyone.** An uninvited visitor must see the same thing as for
 *     an id that was never issued.
 *
 * <h2>Times are asserted as the host's zone, not the reader's</h2>
 * The one assertion about rendering rather than access. An event carries the zone the host meant "7pm" in, and
 * converting it to the reader's local time produces a number nobody can act on for a physical venue. There is no
 * way to check that from the API.
 */

/** An hour that is safely in the future and inside the server's two-year horizon. */
function soon(hoursAhead: number): { iso: string; local: string } {
  const at = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
  at.setSeconds(0, 0);
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    iso: at.toISOString(),
    // The `datetime-local` wire format, in the browser's zone — which is the machine's zone, the same one the
    // form will read from `Intl`.
    local: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`,
  };
}

/**
 * A bearer token for an account.
 *
 * `TestAccount` deliberately carries no token — `createVerifiedAccount` registers and verifies but never signs
 * in, because the suite's other tests establish a session through the real form. So HTTP setup logs in
 * separately, the same way `communities.spec.ts` does.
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

/**
 * Creates an event over HTTP rather than through the form.
 *
 * State setup goes through the API on purpose: a test about what a *visitor* sees should not depend on the create
 * form working, or it fails twice for one cause and neither message says which. The one test whose subject *is*
 * creation drives the form.
 */
async function createEvent(
  account: TestAccount,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const token = await tokenFor(account);
  const response = await fetch(`${API_URL}/api/v1/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
    body: JSON.stringify({
      startsAt: soon(48).iso,
      timezone: 'Asia/Kolkata',
      ...body,
    }),
  });

  /*
   * The body is read exactly once, into a string, and parsed from that.
   *
   * `expect(response.status, await response.text()).toBe(201)` reads better and does not work: a `Response` body
   * is a single-use stream, so consuming it for the failure message leaves `response.json()` throwing
   * "Body is unusable". The failure that produces is a `TypeError` from the helper rather than the assertion
   * message it was written to improve, which is how four tests in this file once reported a fetch bug instead of
   * whatever they were actually checking.
   */
  const raw = await response.text();
  expect(response.status, raw).toBe(201);
  return JSON.parse(raw) as { id: string };
}

test.describe('events', () => {
  test('a signed-out visitor cannot reach events', async ({ page }) => {
    await page.goto('/events');
    await expect(page).toHaveURL(/\/login/);
  });

  test('a committed private event with lost receipt stays locked and can be reviewed only by its owner', async ({
    page,
    context,
    browser,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic event only',
    );
    const host = await createVerifiedAccount('evlostcreate');
    const stranger = await createVerifiedAccount('evcreateviewer');
    const token = await tokenFor(host),
      strangerToken = await tokenFor(stranger);
    const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
    await signIn(page, host);
    await page.goto('/events/new?community=11111111-1111-4111-8111-111111111111');
    const main = page.locator('main#main');
    await expect(main.getByRole('alert')).toContainText(
      'This community is unavailable for hosting an event.',
    );
    await expect(main.getByRole('button', { name: 'Create event', exact: true })).toHaveCount(0);
    await page.goto('/events/new');
    const title = `Synthetic private event lost receipt ${Date.now()}`;
    await main.getByLabel('Name', { exact: true }).fill(title);
    const starts = soon(72);
    await main.getByLabel('Starts', { exact: true }).fill(starts.local);
    await main.getByRole('radio', { name: /Invite only/ }).check();
    const submit = main.getByRole('button', { name: 'Create event', exact: true });
    let writes = 0;
    await page.route('**/events/new', async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(title)) {
        await route.continue();
        return;
      }
      writes++;
      const result = await route.fetch({ maxRedirects: 0 });
      expect(result.status()).toBe(200);
      await route.abort('failed');
    });
    await submit.click();
    await expect(main.getByRole('alert')).toContainText(
      'We couldn’t confirm whether your event was created.',
    );
    await expect(main.getByLabel('Name', { exact: true })).toHaveValue(title);
    await expect(main.getByRole('radio', { name: /Invite only/ })).toBeChecked();
    await expect(submit).toBeDisabled();
    expect(writes).toBe(1);
    const own = await apiAs<{
      items: {
        id: string;
        title: string;
        visibility: string;
        hostId: string;
        canManage: boolean;
        viewerRsvp: string;
        startsAt: string;
      }[];
    }>(token, 'GET', '/api/v1/events/mine?limit=20');
    const matches = own.items.filter((row) => row.title === title);
    expect(matches).toHaveLength(1);
    const confirmed = matches[0]!;
    expect(confirmed).toMatchObject({
      visibility: 'PRIVATE',
      hostId: me.userId,
      canManage: true,
      viewerRsvp: 'GOING',
    });
    expect(Date.parse(confirmed.startsAt)).toBe(Date.parse(starts.iso));
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review your events (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    const mine = review.locator('main#main section[aria-labelledby="mine-heading"]');
    await expect(mine.getByRole('link', { name: new RegExp(title) })).toBeVisible();
    await review.close();
    const strangerContext = await browser.newContext();
    try {
      const strangerPage = await strangerContext.newPage();
      await signIn(strangerPage, stranger);
      await strangerPage.goto(`/e/${confirmed.id}`);
      await expect(strangerPage.locator('main#main').getByText(title, { exact: true })).toHaveCount(
        0,
      );
      const blocked = await fetch(`${API_URL}/api/v1/events/${confirmed.id}`, {
        headers: {
          Authorization: `Bearer ${strangerToken}`,
          'X-Nexora-Platform': 'web',
          'X-Nexora-App-Version': '0.1.0',
        },
      });
      expect(blocked.status).toBe(404);
    } finally {
      await strangerContext.close();
    }
    expect(writes).toBe(1);
  });

  test('creating an event makes you its host and counts you as going', async ({ page }) => {
    test.slow();

    const account = await createVerifiedAccount('evhost');
    await signIn(page, account);

    const starts = soon(72);

    await page.goto('/events/new');
    await page.getByLabel('Name', { exact: true }).fill('Playwright Morning Ride');
    await page.getByLabel('Details (optional)').fill('A ride created by the browser suite.');
    await page.getByLabel('Starts', { exact: true }).fill(starts.local);
    await page.getByLabel('Where (optional)').fill('Cubbon Park, main gate');
    await page.getByRole('button', { name: 'Create event' }).click();

    // The exact confirmed receipt opens the real event document. Scope to committed main,
    // never the duplicate hidden streaming buffer outside it.
    await page.waitForURL(/\/e\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    const createdMain = page.locator('main#main');
    await expect(
      createdMain.getByRole('heading', { name: 'Playwright Morning Ride', level: 1 }),
    ).toBeVisible();
    const venue = createdMain.getByText('Cubbon Park, main gate', { exact: true });
    await expect(venue).toHaveCount(1);
    await expect(venue).toBeVisible();

    /*
     * One going, not zero. The host attends their own event, written in the create transaction — and this
     * assertion is here because the API returned zero for exactly this case until `smoke-events.sh` caught it:
     * the counter was incremented with a native update that detached the entity being projected, so the database
     * was right and the response was wrong.
     */
    /*
     * Anchored, because "going" is all over this page: the RSVP heading asks "Are you going?", the commit button
     * is labelled "Going", and the guest list repeats it per row. An unanchored substring matched four elements
     * and failed on strict mode — which is Playwright doing its job, since a test that matched any one of those
     * would have passed while the count itself was wrong.
     */
    await expect(createdMain.getByText(/^1 going$/)).toBeVisible();
    await expect(createdMain.getByRole('group', { name: 'Your answer' })).toBeVisible();
    await expect(createdMain.getByRole('button', { name: 'Going' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Host controls are present, and offer cancelling rather than deleting.
    await expect(createdMain.getByRole('heading', { name: 'You host this event' })).toBeVisible();
    await expect(createdMain.getByRole('button', { name: 'Cancel this event' })).toBeVisible();
  });

  test('the joining link is withheld until a guest says they are going', async ({ page }) => {
    test.slow();

    const host = await test.step('Prepare the synthetic host', () =>
      createVerifiedAccount('evlinkh'));
    const guest = await test.step('Prepare the synthetic guest', () => {
      clearRateLimits();
      return createVerifiedAccount('evlinkg');
    });

    const joinUrl = 'https://meet.example.test/playwright-withheld';
    const event = await test.step('Create the synthetic online event', () =>
      createEvent(host, {
        title: 'Playwright Online Talk',
        visibility: 'PUBLIC',
        online: true,
        onlineUrl: joinUrl,
      }));

    await test.step('Open the event as the guest', async () => {
      await signIn(page, guest);
      await page.goto(`/e/${event.id}`);
      await expect(
        page.getByRole('heading', { name: 'Playwright Online Talk', level: 1 }),
      ).toBeVisible();
    });

    const activeEvent = page.getByRole('main');
    // The absence check follows the exact href even if its accessible name changes.
    const exactLink = page.locator(`a[href=${JSON.stringify(joinUrl)}]`);
    const linkByName = page.getByRole('link', { name: joinUrl, exact: true });
    const withholdingNotice = activeEvent.getByText(
      'The joining link appears here once you say you are going.',
      { exact: true },
    );

    async function expectLinkWithheld() {
      await expect(withholdingNotice).toBeVisible();
      // Diagnostic labels deliberately omit the private destination value.
      await expect(exactLink, 'the exact event destination is withheld').toHaveCount(0);
      await expect(linkByName, 'no destination-named event link is shown').toHaveCount(0);
    }

    async function answer(name: string) {
      await page.getByRole('button', { name, exact: true }).click();
      // Pressed is optimistic while saving. Require simultaneously pressed and enabled so the
      // test observes the settled answer, including for the branches that must not disclose a URL.
      await expect(page.getByRole('button', { name, exact: true, pressed: true })).toBeEnabled();
    }

    await test.step('Withhold the link before the guest answers', expectLinkWithheld);

    await test.step('Keep the link withheld after an Interested answer', async () => {
      await answer('Interested');
      await expectLinkWithheld();
    });

    await test.step('Show the link only after the Going answer settles', async () => {
      await answer('Going');
      await expect(
        linkByName.and(exactLink),
        'the settled Going answer shows the exact event destination',
      ).toBeVisible();
    });

    await test.step('Withhold the link again when the guest withdraws', async () => {
      await answer("Can't go");
      await expectLinkWithheld();
    });

    await test.step('A committed withdrawal with its response lost never reveals the old URL', async () => {
      const guestToken = await tokenFor(guest);
      await answer('Going');
      await expect(linkByName.and(exactLink)).toBeVisible();
      let release!: () => void;
      let committed!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const received = new Promise<void>((resolve) => {
        committed = resolve;
      });
      let writes = 0;
      await page.route(`**/e/${event.id}`, async (route) => {
        if (
          route.request().method() !== 'POST' ||
          !route.request().postData()?.includes('NOT_GOING')
        ) {
          await route.continue();
          return;
        }
        writes += 1;
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        committed();
        await held;
        await route.abort('failed');
      });
      try {
        await page.getByRole('button', { name: "Can't go", exact: true }).click();
        await received;
        const actual = await apiAs<{ viewerRsvp: string; onlineUrl?: string | null }>(
          guestToken,
          'GET',
          `/api/v1/events/${event.id}`,
        );
        expect(actual.viewerRsvp).toBe('NOT_GOING');
        expect(actual.onlineUrl ?? null).toBeNull();
        // The real backend has withdrawn eligibility, but the browser is still awaiting the response.
        await expect(exactLink).toHaveCount(0);
        await expect(page.getByRole('button', { name: "Can't go", exact: true })).toBeDisabled();
      } finally {
        release();
      }
      await expect(activeEvent.getByRole('alert')).toContainText(
        'We couldn’t confirm your answer.',
      );
      await expect(exactLink).toHaveCount(0);
      await expect(page.getByRole('button', { name: "Can't go", exact: true })).toBeDisabled();
      expect(writes).toBe(1);
      await activeEvent.getByRole('button', { name: 'Reload event', exact: true }).click();
      await expect(
        page.getByRole('button', { name: "Can't go", exact: true, pressed: true }),
      ).toBeEnabled();
      await expectLinkWithheld();
      expect(writes).toBe(1);
    });
  });

  test('a committed lost event cancellation keeps the manager reason and locks replay until review', async ({
    page,
    context,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic event only',
    );
    const host = await createVerifiedAccount('evlostcancel');
    const token = await tokenFor(host);
    const { id } = await createEvent(host, {
      title: `Synthetic cancellation ${Date.now()}`,
      visibility: 'PUBLIC',
      online: false,
    });
    await signIn(page, host);
    await page.goto(`/e/${id}`);
    const main = page.locator('main#main');
    await main.getByRole('button', { name: 'Cancel this event', exact: true }).click();
    const reason = main.getByLabel('Why is it cancelled?');
    const message = 'Synthetic fixture venue cancelled';
    await reason.fill(message);
    const confirm = main.getByRole('button', { name: 'Cancel the event', exact: true });
    let writes = 0;
    await page.route(`**/e/${id}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(message)) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await confirm.click();
    await expect(main.getByRole('alert')).toContainText(
      'We couldn’t confirm whether this event was cancelled.',
    );
    await expect(reason).toHaveValue(message);
    await expect(confirm).toBeDisabled();
    expect(writes).toBe(1);
    expect(new URL(page.url()).pathname).toBe(`/e/${id}`);
    const current = await apiAs<{
      id: string;
      state: string;
      cancelReason: string;
      canManage: boolean;
    }>(token, 'GET', `/api/v1/events/${id}`);
    expect(current).toMatchObject({
      id,
      state: 'CANCELLED',
      cancelReason: message,
      canManage: true,
    });
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review the event (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    const reviewMain = review.locator('main#main');
    const cancellation = reviewMain.getByRole('alert');
    await expect(cancellation).toHaveCount(1);
    await expect(cancellation).toHaveText(`Cancelled by the host: ${message}`);
    await expect(cancellation).toBeVisible();
    await expect(
      reviewMain.getByRole('button', { name: 'Cancel this event', exact: true }),
    ).toHaveCount(0);
    await review.close();
    expect(writes).toBe(1);
  });

  test('a cancelled event stays readable and stops accepting answers', async ({ browser }) => {
    test.slow();

    const host = await createVerifiedAccount('evcanch');
    clearRateLimits();
    const guest = await createVerifiedAccount('evcancg');

    const event = await createEvent(host, {
      title: 'Playwright Cancelled Meetup',
      visibility: 'PUBLIC',
      locationName: 'Somewhere',
    });

    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();
    try {
      const hostPage = await hostContext.newPage();
      await signIn(hostPage, host);
      await hostPage.goto(`/e/${event.id}`);

      // Two-step, because the reason is the confirmation. A one-tap cancel on a control that notifies every
      // attendee is a mis-tap waiting to happen.
      await hostPage.getByRole('button', { name: 'Cancel this event' }).click();
      await hostPage.getByLabel('Why is it cancelled?').fill('The venue fell through.');
      await hostPage.getByRole('button', { name: 'Cancel the event' }).click();

      await expect(
        hostPage.getByRole('main').getByRole('alert').filter({ hasText: 'Cancelled by the host:' }),
      ).toBeVisible({ timeout: 15_000 });

      const guestPage = await guestContext.newPage();
      await signIn(guestPage, guest);
      await guestPage.goto(`/e/${event.id}`);

      // Still readable, with the reason — the people who were going are exactly who needs to see this.
      await expect(
        guestPage.getByRole('heading', { name: 'Playwright Cancelled Meetup', level: 1 }),
      ).toBeVisible();
      const guestEvent = guestPage.getByRole('main');
      await expect(guestEvent.getByRole('alert')).toHaveText(
        'Cancelled by the host: The venue fell through.',
      );

      // And the controls are gone rather than present and failing.
      await expect(guestPage.getByRole('group', { name: 'Your answer' })).toHaveCount(0);
      await expect(
        guestEvent.getByText('This event was cancelled, so answers are closed.', { exact: true }),
      ).toBeVisible();
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test('a PRIVATE event is indistinguishable from one that does not exist', async ({ browser }) => {
    test.slow();

    const host = await createVerifiedAccount('evprivh');
    clearRateLimits();
    const outsider = await createVerifiedAccount('evprivo');

    const event = await createEvent(host, {
      title: 'Playwright Private Dinner',
      visibility: 'PRIVATE',
    });

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, outsider);

      // A real id the viewer was not invited to.
      await page.goto(`/e/${event.id}`);
      await expect(page.getByText('Playwright Private Dinner')).toHaveCount(0);
      const privateBody = await page.locator('body').innerText();

      // An id that was never issued.
      await page.goto('/e/00000000-0000-4000-8000-000000000000');
      const absentBody = await page.locator('body').innerText();

      /*
       * The two must not be tellable apart. Asserted on the rendered text rather than the status code, because
       * the leak this guards against is a UI one: a page that says "you have not been invited to this event" is
       * a correct 404 that confirms the event exists.
       */
      expect(privateBody).toBe(absentBody);

      // Nor may it appear in discovery, which carries only public events.
      await page.goto('/events');
      await expect(page.getByText('Playwright Private Dinner')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('an event shows the time in the host timezone, named', async ({ page }) => {
    test.slow();

    const host = await createVerifiedAccount('evzone');
    const event = await createEvent(host, {
      title: 'Playwright Zone Check',
      visibility: 'PUBLIC',
      timezone: 'Asia/Kolkata',
    });

    await signIn(page, host);
    await page.goto(`/e/${event.id}`);

    /*
     * The zone abbreviation is in the output. Which abbreviation `Intl` produces for a given zone varies by
     * runtime — Node has rendered Asia/Kolkata as both "GMT+5:30" and "IST" across versions — so this asserts
     * that a zone is named at all rather than pinning the spelling. Pinning it would make the test a bet on the
     * ICU data version.
     *
     * The point being defended is that the reader is never shown a bare converted time. A test that asserted a
     * specific string would break on a Node upgrade and tell nobody anything about that.
     */
    const time = page.locator('time').first();
    await expect(time).toBeVisible();
    const rendered = (await time.innerText()).trim();
    expect(rendered).toMatch(/(GMT|UTC|[A-Z]{3,4})/);

    // And the machine-readable instant is on the element, so copy-paste and assistive tech get the real value.
    await expect(time).toHaveAttribute('dateTime', /^\d{4}-\d{2}-\d{2}T/);
  });

  test('events are reachable from the main navigation', async ({ page }) => {
    test.slow();

    const account = await createVerifiedAccount('evnav');
    await signIn(page, account);

    /*
     * Scoped to the single "Main" landmark — the desktop rail at `lg` and up, the bottom bar below it; only one
     * is in the accessibility tree at any width. Events is a secondary destination since the navigation IA
     * pass, so it sits behind "More" at every width: open the disclosure, then follow the link.
     */
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('button', { name: 'More' }).click();
    await expect(main.getByRole('button', { name: 'More' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await main.getByRole('link', { name: 'Events' }).click();

    await expect(page).toHaveURL(/\/events$/);
    await expect(page.getByRole('heading', { name: 'Events', level: 1 })).toBeVisible();

    // The empty state offers the next action rather than just stating a fact.
    await expect(page.getByRole('link', { name: 'Create' })).toBeVisible();
  });
});
