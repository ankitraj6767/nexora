import { writeFile } from 'node:fs/promises';
import { test, expect, type Frame, type Page, type Request, type Response } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Comment order (`?sort=` on the thread) and pinning (`PUT /comments/{id}/pin`), from the post page.
 *
 * Comments are written over the API so their order is known; the thread's rendered order and the server's
 * `pinned` flag are then checked against each other.
 */
function commentThread(page: Page) {
  return page.getByRole('main').locator('section[aria-labelledby="comments-heading"]');
}

function commentBodies(page: Page) {
  return commentThread(page).locator('article p.whitespace-pre-wrap');
}

function observeNewestNavigation(page: Page, postPath: string) {
  const origin = new URL(page.url()).origin;
  const started = performance.now();
  type Phase = 'start' | 'headers' | 'finished' | 'aborted' | 'failed';
  // A matching fetch can be a Next prefetch; it is not proof that the click ran or a page changed.
  type Entry = {
    sequence: number;
    kind: 'document' | 'fetch';
    newest: boolean;
    flight: boolean;
    prefetch: boolean;
  };
  const events: (Entry & { phase: Phase; ms: number; status?: number })[] = [];
  const requests = new WeakMap<Request, Entry>();
  let sequence = 0;
  let eventLimitReached = false;
  let clickResolved = false;
  let waitResolved = false;
  let mainFrameReachedNewest = false;
  let domContentLoadedAtNewest = false;
  let loadAtNewest = false;

  function onPost(url: URL | null) {
    return url !== null && url.origin === origin && url.pathname === postPath;
  }
  function isNewest(raw: string) {
    const url = URL.parse(raw);
    return onPost(url) && url?.search === '?sort=NEWEST';
  }
  function note(request: Request, phase: Phase, status?: number) {
    const entry = requests.get(request);
    if (!entry) return;
    if (events.length >= 40) {
      eventLimitReached = true;
      return;
    }
    events.push({
      ...entry,
      phase,
      ms: Math.round(performance.now() - started),
      status,
    });
  }
  function requestStarted(request: Request) {
    const url = URL.parse(request.url());
    const kind = request.resourceType();
    if (!onPost(url) || (kind !== 'document' && kind !== 'fetch') || request.method() !== 'GET')
      return;
    if (events.length >= 40) {
      eventLimitReached = true;
      return;
    }
    const headers = request.headers();
    requests.set(request, {
      sequence: ++sequence,
      kind,
      newest: url?.searchParams.get('sort') === 'NEWEST',
      flight: headers.rsc === '1',
      prefetch:
        headers['next-router-prefetch'] !== undefined ||
        headers['next-router-segment-prefetch'] !== undefined,
    });
    note(request, 'start');
  }
  function responseHeaders(response: Response) {
    const status = response.status();
    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      note(response.request(), 'headers', status);
    }
  }
  const requestFinished = (request: Request) => note(request, 'finished');
  const requestFailed = (request: Request) => {
    if (requests.has(request)) {
      note(request, request.failure()?.errorText === 'net::ERR_ABORTED' ? 'aborted' : 'failed');
    }
  };
  const frameReached = (frame: Frame) => {
    if (frame === page.mainFrame() && isNewest(frame.url())) mainFrameReachedNewest = true;
  };
  const domLoaded = () => {
    if (isNewest(page.url())) domContentLoadedAtNewest = true;
  };
  const loaded = () => {
    if (isNewest(page.url())) loadAtNewest = true;
  };
  page.on('request', requestStarted);
  page.on('response', responseHeaders);
  page.on('requestfinished', requestFinished);
  page.on('requestfailed', requestFailed);
  page.on('framenavigated', frameReached);
  page.on('domcontentloaded', domLoaded);
  page.on('load', loaded);

  return {
    clicked: () => {
      clickResolved = true;
    },
    waited: () => {
      waitResolved = true;
    },
    documentControl: () =>
      clickResolved && !waitResolved ? readNewestDocumentControl(page, origin, postPath) : null,
    stop() {
      page.off('request', requestStarted);
      page.off('response', responseHeaders);
      page.off('requestfinished', requestFinished);
      page.off('requestfailed', requestFailed);
      page.off('framenavigated', frameReached);
      page.off('domcontentloaded', domLoaded);
      page.off('load', loaded);
    },
    state() {
      return {
        clickResolved,
        waitResolved,
        mainFrameReachedNewest,
        currentNewestUrl: isNewest(page.url()),
        domContentLoadedAtNewest,
        loadAtNewest,
        eventLimitReached,
        events,
      };
    },
  };
}

/**
 * Independent same-session document GET only after the existing Link click fails.
 * This does not recover or retry the click, change the original page or count as a pass.
 */
async function readNewestDocumentControl(page: Page, origin: string, postPath: string) {
  const base = URL.parse(origin);
  const target = URL.parse(`${origin}${postPath}?sort=NEWEST`);
  if (
    process.env.PLAYWRIGHT_BASE_URL ||
    base?.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
    !/^\/p\/[A-Za-z0-9-]+$/.test(postPath) ||
    !target ||
    target.origin !== origin
  ) {
    return { outcome: 'not-local-fixture' } as const;
  }

  let control: Page | undefined;
  try {
    control = await page.context().newPage();
    const response = await control.goto(target.href, {
      waitUntil: 'domcontentloaded',
      timeout: 2_500,
    });
    const request = response?.request();
    const status = response?.status() ?? null;
    const document =
      request?.isNavigationRequest() === true && request.resourceType() === 'document';
    const exactUrl = control.url() === target.href;
    const redirected = request?.redirectedFrom() != null;
    if (status !== 200 || !document || !exactUrl || redirected) {
      return { outcome: 'not-exact-document', status, document, exactUrl, redirected } as const;
    }
    const rendered = await commentThread(control).evaluate(
      (section) => {
        const active = section.querySelector(
          'nav[aria-label="Sort comments"] a[aria-current="true"]',
        );
        const first = section.querySelector('article p.whitespace-pre-wrap');
        return {
          newestSelected: active?.textContent?.trim() === 'Newest' && active.checkVisibility(),
          expectedFirst:
            first?.textContent?.trim() === 'The second comment' && first.checkVisibility(),
        };
      },
      null,
      { timeout: 750 },
    );
    return { outcome: 'observed', status, document, exactUrl, redirected, ...rendered } as const;
  } catch {
    return { outcome: 'unavailable' } as const;
  } finally {
    await control?.close().catch(() => {});
  }
}

async function visibleNewestSnapshot(page: Page) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      page
        .evaluate(() => {
          const active = document.querySelector(
            'main section[aria-labelledby="comments-heading"] nav[aria-label="Sort comments"] a[aria-current="true"]',
          );
          return {
            readyState: document.readyState,
            newestSelectedVisible:
              active?.textContent?.trim() === 'Newest' && active.checkVisibility(),
          };
        })
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 250);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test.describe('comments: sort and pin', () => {
  // The failed wait can consume the entire test timeout. The hook still runs before page teardown.
  const pending = new WeakMap<Page, ReturnType<typeof observeNewestNavigation>>();
  test.afterEach(async ({ page }, testInfo) => {
    const observation = pending.get(page);
    if (!observation) return;
    pending.delete(page);
    observation.stop();
    if (testInfo.status === testInfo.expectedStatus) return;
    try {
      const state = observation.state();
      const dom = await visibleNewestSnapshot(page).catch(() => null);
      const documentControl = await observation.documentControl();
      // CI uses list and GitHub reporters. Save the evidence under test-results so the artifact contains it.
      const evidence = testInfo.outputPath('newest-comment-navigation.json');
      await writeFile(evidence, JSON.stringify({ ...state, dom, documentControl }), {
        mode: 0o600,
      });
      await testInfo.attach('newest-comment-navigation', {
        path: evidence,
        contentType: 'application/json',
      });
    } catch {
      // An unavailable snapshot or attachment must not replace the original test failure.
    }
  });

  test('the author sorts the thread and pins a comment, which leads every order', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2ecpa');
    const commenter = await createVerifiedAccount('e2ecpb');
    const authorToken = await tokenFor(author);
    const commenterToken = await tokenFor(commenter);
    const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: `Discuss ${Date.now()}`,
      audience: 'PUBLIC',
    });
    const first = await apiAs<{ id: string }>(
      commenterToken,
      'POST',
      `/api/v1/posts/${post.id}/comments`,
      { body: 'The first comment' },
    );
    // Distinct creation instants, so oldest and newest cannot tie.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await apiAs(commenterToken, 'POST', `/api/v1/posts/${post.id}/comments`, {
      body: 'The second comment',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);

    // Default is oldest first.
    const sort = commentThread(page).getByRole('navigation', {
      name: 'Sort comments',
    });
    await expect(sort.getByRole('link', { name: 'Oldest' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(commentBodies(page).first()).toHaveText('The first comment');

    // Newest first, through the link row (keyboard-reachable, no select that navigates on arrow).
    const observation = observeNewestNavigation(page, `/p/${post.id}`);
    pending.set(page, observation);
    await sort.getByRole('link', { name: 'Newest' }).click();
    observation.clicked();
    await page.waitForURL(`**/p/${post.id}?sort=NEWEST`);
    observation.waited();
    await expect(commentBodies(page).first()).toHaveText('The second comment');
    observation.stop();
    pending.delete(page);

    // Pin the older comment: it now leads even the newest-first order.
    const firstArticle = commentThread(page).locator('article', {
      hasText: 'The first comment',
    });
    await firstArticle.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(firstArticle.getByText('Pinned', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(commentBodies(page).first()).toHaveText('The first comment');
    await expect
      .poll(async () => {
        const thread = await apiAs<{ id: string; pinned: boolean }[]>(
          authorToken,
          'GET',
          `/api/v1/posts/${post.id}/comments?sort=NEWEST`,
        );
        return thread.find((comment) => comment.id === first.id)?.pinned;
      })
      .toBe(true);

    // And unpin.
    await firstArticle.getByRole('button', { name: 'Unpin' }).click();
    await expect(firstArticle.getByText('Pinned', { exact: true })).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(firstArticle).toBeVisible();
    await expect(firstArticle.getByRole('button', { name: 'Pin', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(commentBodies(page).first()).toHaveText('The second comment');
    await expect(page).toHaveURL(`/p/${post.id}?sort=NEWEST`);

    // Replacing one pinned root clears the old root without losing the active order.
    await firstArticle.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(firstArticle.getByText('Pinned', { exact: true })).toBeVisible();
    const secondArticle = commentThread(page).locator('article', {
      hasText: 'The second comment',
    });
    await secondArticle.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(secondArticle.getByText('Pinned', { exact: true })).toBeVisible();
    await expect(firstArticle).toBeVisible();
    await expect(firstArticle.getByRole('button', { name: 'Pin', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(commentThread(page).getByText('Pinned', { exact: true })).toHaveCount(1);
    await expect(commentBodies(page).first()).toHaveText('The second comment');
    await expect(page).toHaveURL(`/p/${post.id}?sort=NEWEST`);
  });

  test('only the post author is offered Pin', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2ecpo');
    const reader = await createVerifiedAccount('e2ecpr');
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: `Mine to pin ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await apiAs(await tokenFor(reader), 'POST', `/api/v1/posts/${post.id}/comments`, {
      body: 'A reader comment',
    });

    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);
    await expect(commentThread(page).getByText('A reader comment', { exact: true })).toBeVisible();
    await expect(commentThread(page).getByRole('button', { name: 'Pin', exact: true })).toHaveCount(
      0,
    );
  });
});
