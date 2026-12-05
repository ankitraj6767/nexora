import {
  test,
  expect,
  type Page,
  type Request,
  type Response,
  type TestInfo,
} from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

/**
 * The feed: composing, reacting, hiding.
 *
 * Every assertion crosses the whole stack. A post typed into the composer travels to the API, into
 * the transactional outbox, through the drain worker, out to a timeline row, and back through the
 * privacy gate before it can appear — so "the post I wrote is on screen" is a stronger claim here
 * than it looks.
 */

/** The drain worker polls on a ~1s fixed delay, so a fresh post needs a beat to be fanned out. */
const DRAIN_GRACE_MS = 4000;

/**
 * The list item holding a given post.
 *
 * Assertions about a post's own chrome — its audience badge, its reaction button — have to be scoped
 * to it. The composer above the feed contains an audience `<select>` whose options carry the same
 * words as the badges, so a page-wide text lookup can resolve to a hidden `<option>` and report a
 * failure about markup that is perfectly correct.
 */
function postCard(page: Page, body: string) {
  return page.getByRole('listitem').filter({ hasText: body });
}

/**
 * Waits for the Server Action triggered by `trigger` to finish on the server.
 *
 * Reactions render optimistically, so the UI shows the new state before the request completes.
 * Reloading at that moment races the in-flight action: the feed gets re-read before the reaction is
 * committed, and the assertion afterwards fails against a server that was simply not finished yet.
 * That is a race in the test, not in the product — the API log showed the PUT succeeding with 200
 * after the reload had already been requested.
 *
 * Server Actions POST to the URL of the page that invoked them, which is what this matches.
 */
async function withServerAction(page: Page, trigger: () => Promise<void>): Promise<void> {
  const settled = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/feed'),
  );
  await trigger();
  await settled;
}

type FeedMarker =
  | 'submit-click-resolved'
  | 'composer-cleared'
  | 'timeline-visible'
  | 'before-teardown';
type FeedRequest = { id: number; kind: 'action' | 'refresh' | 'prefetch' };
type FeedEvent =
  | { phase: FeedMarker }
  | (FeedRequest & { phase: 'start' | 'finished' })
  | (FeedRequest & { phase: 'headers'; status: number })
  | (FeedRequest & { phase: 'failed'; reason: 'aborted' | 'other' });

/**
 * Capture a bounded lifecycle for this page's same-origin feed action and RSC requests.
 * Do not retain URLs, query parameters, header values, errors, or content in the attachment.
 */
function observeFeedRefresh(page: Page) {
  const origin = URL.parse(page.url())?.origin;
  const started = performance.now();
  const events: (FeedEvent & { ms: number })[] = [];
  const tracked = new WeakMap<Request, FeedRequest>();
  let nextId = 0;
  // Reserve four slots for the code checkpoints even when network activity fills the buffer.
  const networkLimit = 60;
  let networkEvents = 0;
  function record(event: FeedEvent) {
    if ('id' in event) {
      if (networkEvents >= networkLimit) return;
      networkEvents++;
    }
    events.push({ ms: Math.round(performance.now() - started), ...event });
  }
  function onRequest(request: Request) {
    if (networkEvents >= networkLimit) return;
    const url = URL.parse(request.url());
    if (url === null || url.origin !== origin || url.pathname !== '/feed') return;
    const headers = request.headers();
    let kind: FeedRequest['kind'];
    if (request.method() === 'POST' && Boolean(headers['next-action'])) {
      kind = 'action';
    } else if (request.method() === 'GET' && headers.rsc === '1') {
      const prefetch =
        Boolean(headers['next-router-prefetch']) ||
        Boolean(headers['next-router-segment-prefetch']);
      kind = prefetch ? 'prefetch' : 'refresh';
    } else {
      return;
    }
    const entry = { id: ++nextId, kind };
    tracked.set(request, entry);
    record({ ...entry, phase: 'start' });
  }
  function onResponse(response: Response) {
    const entry = tracked.get(response.request());
    const status = response.status();
    if (entry && Number.isInteger(status) && status >= 100 && status <= 599) {
      record({ ...entry, phase: 'headers', status });
    }
  }
  function onFinished(request: Request) {
    const entry = tracked.get(request);
    if (entry) record({ ...entry, phase: 'finished' });
  }
  function onFailed(request: Request) {
    const entry = tracked.get(request);
    if (!entry) return;
    const reason = request.failure()?.errorText === 'net::ERR_ABORTED' ? 'aborted' : 'other';
    record({ ...entry, phase: 'failed', reason });
  }
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);
  return {
    mark: (phase: FeedMarker) => record({ phase }),
    read: () => JSON.stringify(events),
    stop() {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfinished', onFinished);
      page.off('requestfailed', onFailed);
    },
  };
}

async function withFeedRefreshDiagnostic(
  page: Page,
  testInfo: TestInfo,
  run: (mark: (phase: FeedMarker) => void) => Promise<void>,
) {
  const refresh = observeFeedRefresh(page);
  let reachedAssertions = false;
  try {
    await run((phase) => {
      if (phase === 'submit-click-resolved') reachedAssertions = true;
      refresh.mark(phase);
    });
  } catch (error) {
    if (reachedAssertions) {
      // Snapshot before Playwright tears down the page and aborts in-flight requests.
      refresh.mark('before-teardown');
      try {
        await testInfo.attach('feed-refresh-lifecycle', {
          body: refresh.read(),
          contentType: 'application/json',
        });
      } catch {
        // Attachment failure must not replace the failed browser assertion.
      }
    }
    throw error;
  } finally {
    refresh.stop();
  }
}

test.describe('feed', () => {
  test('a new account sees an empty feed with a real empty state', async ({ page }) => {
    const account = await createVerifiedAccount('e2eempty');
    await signIn(page, account);

    // An empty state, not a blank region. Brief §44 requires one on every screen, and a bare page
    // is indistinguishable from a failed load.
    await expect(page.getByRole('heading', { name: /your feed is empty/i })).toBeVisible();
    await expect(page.getByPlaceholder("What's happening?")).toBeVisible();
  });

  test('composing a post makes it appear in the feed', async ({ page }, testInfo) => {
    const account = await createVerifiedAccount('e2epost');
    await signIn(page, account);

    const body = `Playwright wrote this at ${Date.now()}`;

    await withFeedRefreshDiagnostic(page, testInfo, async (mark) => {
      await page.getByPlaceholder("What's happening?").fill(body);
      await page.getByLabel('Who can see this').selectOption('PUBLIC');
      await page.getByRole('button', { name: /^post$/i }).click();
      mark('submit-click-resolved');

      // The composer clears only on a confirmed success. Asserting that first proves the action
      // returned ok rather than that the text merely left the box.
      await expect(page.getByPlaceholder("What's happening?")).toHaveValue('', { timeout: 15_000 });
      mark('composer-cleared');

      // Then the post itself, once the drain has fanned it out to the author's own timeline.
      await expect(page.getByText(body)).toBeVisible({ timeout: DRAIN_GRACE_MS + 10_000 });
      mark('timeline-visible');

      // The audience is shown on every post, including public ones. Knowing who can see what you
      // wrote is the reassurance the whole privacy model is for.
      //
      // Scoped to the post rather than the page: the composer's audience <select> contains an
      // <option>Public</option>, so a page-wide text match resolves to that hidden option instead and
      // fails while the badge it was meant to check is rendered correctly.
      await expect(postCard(page, body).getByText('Public')).toBeVisible();
    });
  });

  test('an over-length post cannot be submitted, and the text is not lost', async ({ page }) => {
    const account = await createVerifiedAccount('e2elong');
    await signIn(page, account);

    const composer = page.getByPlaceholder("What's happening?");
    const tooLong = 'x'.repeat(5001);
    await composer.fill(tooLong);

    // Disabled rather than truncating. Silently cutting a paste loses text without telling anyone,
    // which brief §45 rules out.
    await expect(page.getByRole('button', { name: /^post$/i })).toBeDisabled();
    await expect(composer).toHaveValue(tooLong);
  });

  test('reacting is optimistic and survives a reload', async ({ page }) => {
    const account = await createVerifiedAccount('e2react');
    await signIn(page, account);

    const body = `React to this ${Date.now()}`;
    await page.getByPlaceholder("What's happening?").fill(body);
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByText(body)).toBeVisible({ timeout: DRAIN_GRACE_MS + 10_000 });

    const card = postCard(page, body);
    const like = card.getByRole('button', { name: /like this post/i });
    await expect(like).toHaveAttribute('aria-pressed', 'false');

    await withServerAction(page, () => like.click());

    // aria-pressed rather than a class or an icon: it is what a screen reader announces, so
    // asserting it covers both the visual and the accessible state at once.
    await expect(card.getByRole('button', { name: /remove your reaction/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Reload to prove it was persisted rather than only optimistic. An optimistic update that never
    // reached the server looks identical until the page is refreshed.
    await page.reload();
    await expect(
      postCard(page, body).getByRole('button', { name: /remove your reaction/i }),
    ).toBeVisible();

    // And unreact, which must also persist.
    const unlike = postCard(page, body).getByRole('button', { name: /remove your reaction/i });
    await withServerAction(page, () => unlike.click());
    await expect(
      postCard(page, body).getByRole('button', { name: /like this post/i }),
    ).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(
      postCard(page, body).getByRole('button', { name: /like this post/i }),
    ).toBeVisible();
  });

  test('a private post is visible to its author and carries the right audience label', async ({
    page,
  }, testInfo) => {
    const account = await createVerifiedAccount('e2epriv');
    await signIn(page, account);

    const body = `Only me ${Date.now()}`;
    await withFeedRefreshDiagnostic(page, testInfo, async (mark) => {
      await page.getByPlaceholder("What's happening?").fill(body);
      await page.getByLabel('Who can see this').selectOption('PRIVATE');
      await page.getByRole('button', { name: /^post$/i }).click();
      mark('submit-click-resolved');

      // "Only me", not PRIVATE. The enum is a database value; the label is what a person reads, and
      // rendering the raw value would be the kind of leak of internals that erodes trust in a privacy
      // control.
      await expect(page.getByText(body)).toBeVisible({ timeout: DRAIN_GRACE_MS + 10_000 });
      mark('timeline-visible');
      await expect(postCard(page, body).getByText('Only you')).toBeVisible();
    });
  });

  test('the chronological tabs are reachable and labelled', async ({ page }) => {
    const account = await createVerifiedAccount('e2etabs');
    await signIn(page, account);

    const feedNav = page.getByRole('navigation', { name: 'Feed' });
    await expect(feedNav.getByRole('link', { name: 'For you' })).toBeVisible();

    await feedNav.getByRole('link', { name: 'Following' }).click();
    await expect(page).toHaveURL(/tab=following/);
    // aria-current marks the active tab for assistive technology, not just a colour change.
    await expect(feedNav.getByRole('link', { name: 'Following' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      page.getByRole('heading', { name: /nothing from the people you follow/i }),
    ).toBeVisible();

    await feedNav.getByRole('link', { name: 'Friends' }).click();
    await expect(page).toHaveURL(/tab=friends/);
    await expect(page.getByRole('heading', { name: /no posts from friends yet/i })).toBeVisible();
  });
});
