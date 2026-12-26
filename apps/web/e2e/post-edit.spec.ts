import { test, expect, type Request, type Route } from '@playwright/test';
import type { PostView } from '@/lib/types';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import { apiAs } from './helpers/api';
import { observePostEditOrdering } from './helpers/post-edit-ordering';
import { matchesFixtureRevision, readFixtureRevision } from './helpers/post-edit-outcome';

/**
 * Editing a post from its page: `PATCH /posts/{postId}` with only the fields that changed.
 *
 * Checked against the server's `PostView` afterwards — body, `locationName`, `feeling` and `editedAt` — so a
 * dialog that closes without saving fails here.
 */
test.describe('post edit', () => {
  test('the author edits the text, adds a place and a feeling, and readers see "edited"', async ({
    page,
  }, testInfo) => {
    test.slow();
    const author = await createVerifiedAccount('e2eedit');
    const token = await tokenFor(author);
    const original = `Original words ${Date.now()}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body: original,
      audience: 'PUBLIC',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Edit post' });
    await expect(dialog).toBeVisible();
    // Nothing changed yet, so there is nothing to save.
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

    const revised = `Revised words ${Date.now()}`;
    await dialog.getByLabel('Post text').fill(revised);
    await dialog.getByLabel('Location').fill('Pune');
    await dialog.getByLabel('How are you feeling?').selectOption('GRATEFUL');
    const ordering = observePostEditOrdering(page);
    let readingPersistence = false;
    try {
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      ordering.dialogHidden();

      await expect(page.getByText(revised)).toBeVisible();
      ordering.revisedVisible();
      await expect(page.getByText(original)).toHaveCount(0);
      await expect(page.getByText(/feeling grateful · at Pune/)).toBeVisible();
      await expect(page.getByText(/^edited/)).toBeVisible();

      readingPersistence = true;
      const saved = await apiAs<{
        body: string;
        locationName?: string;
        feeling?: string;
        editedAt?: string;
      }>(token, 'GET', `/api/v1/posts/${post.id}`);
      expect(saved.body).toBe(revised);
      expect(saved.locationName).toBe('Pune');
      expect(saved.feeling).toBe('GRATEFUL');
      expect(saved.editedAt).toBeTruthy();
    } catch (error) {
      await ordering
        .captureFailedOutcome({
          original,
          revised,
          ...(readingPersistence
            ? {}
            : {
                readPersistence: () =>
                  readFixtureRevision(token, {
                    id: post.id,
                    body: revised,
                    locationName: 'Pune',
                    feeling: 'GRATEFUL',
                  }),
              }),
        })
        .catch(() => {});
      throw error;
    } finally {
      ordering.save(testInfo);
    }
  });

  test('clearing the place and feeling sends the clear flags, and Escape discards a draft', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eeditclr');
    const token = await tokenFor(author);
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body: `Clear me ${Date.now()}`,
      audience: 'PUBLIC',
      location: { name: 'Delhi' },
      feeling: 'HAPPY',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);

    // A draft abandoned with Escape is not saved.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Edit post' });
    await dialog.getByLabel('Post text').fill('Never saved');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Edit post' });
    await expect(dialog.getByLabel('Post text')).not.toHaveValue('Never saved');
    await dialog.getByLabel('Location').fill('');
    await dialog.getByLabel('How are you feeling?').selectOption('');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    const saved = await apiAs<{ locationName?: string; feeling?: string }>(
      token,
      'GET',
      `/api/v1/posts/${post.id}`,
    );
    expect(saved.locationName).toBeUndefined();
    expect(saved.feeling).toBeUndefined();
  });

  test('a committed edit with a lost response keeps its exact draft and blocks blind resubmission', async ({
    page,
    context,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eeditlost');
    const token = await tokenFor(author);
    const original = `Original draft ${Date.now()}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body: original,
      audience: 'PUBLIC',
    });
    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit post' });
    const revised = `Committed edit ${Date.now()}`;
    const text = dialog.getByLabel('Post text');
    await text.fill(revised);
    let writes = 0;
    await page.route(`**/p/${post.id}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(revised)) {
        await route.continue();
        return;
      }
      writes += 1;
      const real = await route.fetch({ maxRedirects: 0 });
      expect(real.status()).toBe(200);
      await route.abort('failed');
    });
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    await expect(dialog.getByRole('alert')).toContainText(
      'We couldn’t confirm whether the edit was saved.',
    );
    await expect(dialog).toBeVisible();
    await expect(text).toHaveValue(revised);
    await expect(save).toBeDisabled();
    expect(writes).toBe(1);
    const actual = await apiAs<{ id: string; body: string; isOwn: boolean; editedAt?: string }>(
      token,
      'GET',
      `/api/v1/posts/${post.id}`,
    );
    expect(actual).toMatchObject({ id: post.id, body: revised, isOwn: true });
    expect(actual.editedAt).toBeTruthy();
    const review = context.waitForEvent('page');
    await dialog.getByRole('link', { name: 'Check the post (opens in a new tab)' }).click();
    const reviewPage = await review;
    await expect(reviewPage.locator('main').getByText(revised, { exact: true })).toBeVisible();
    await reviewPage.close();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
    expect(writes).toBe(1);
    await page.reload();
    await expect(page.locator('main').getByText(revised, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  });

  test('the actual page author edits a page post without disclosing their personal author id', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      !usesDisposablePageAuthorFixture(),
      'Requires the isolated hosted creator-role page author fixture',
    );
    const { account: author, token } = await createVerifiedPageAuthor('e2epageedit');
    const brandPage = await apiAs<{ id: string }>(token, 'POST', '/api/v1/pages', {
      name: 'Synthetic editorial page',
      slug: `${author.handle}-page`,
      category: 'Education',
    });
    const publishedPage = await apiAs<{ id: string; state: string }>(
      token,
      'POST',
      `/api/v1/pages/${brandPage.id}/state`,
      { state: 'PUBLISHED' },
    );
    expect(publishedPage).toMatchObject({ id: brandPage.id, state: 'PUBLISHED' });
    const post = await apiAs<{
      id: string;
      authorId?: string;
      authorPage?: { pageId: string };
      isOwn: boolean;
    }>(token, 'POST', '/api/v1/posts', {
      body: 'Original page editorial',
      audience: 'PUBLIC',
      authorPageId: brandPage.id,
    });
    const initial = await apiAs<PostView>(token, 'GET', `/api/v1/posts/${post.id}`);
    expect(initial.isOwn).toBe(true);
    expect(initial.authorPage?.pageId).toBe(brandPage.id);
    expect(initial.authorId ?? null).toBeNull();
    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit post' });
    const revised = `Updated page editorial ${Date.now()}`;
    await dialog.getByLabel('Post text').fill(revised);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('main').getByText(revised, { exact: true })).toBeVisible();
    const persisted = await apiAs<PostView>(token, 'GET', `/api/v1/posts/${post.id}`);
    expect(persisted).toMatchObject({
      id: post.id,
      isOwn: true,
      body: revised,
      authorPage: { pageId: brandPage.id },
    });
    expect(persisted.authorId ?? null).toBeNull();
    expect(persisted.editedAt).toBeTruthy();
  });

  test('somebody else sees no edit control', async ({ page }) => {
    const author = await createVerifiedAccount('e2eeditown');
    const reader = await createVerifiedAccount('e2eeditrd');
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: `Not yours ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  });

  test('keeps the same confirmed author edit visible while its separate post read is held', async ({
    page,
  }) => {
    test.slow();
    test.skip(Boolean(process.env.PLAYWRIGHT_BASE_URL), 'Requires an isolated local fixture');
    const local = (url: URL) =>
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password;
    const backend = new URL(API_URL);
    test.skip(
      !local(backend) || backend.pathname !== '/' || Boolean(backend.search || backend.hash),
      'Requires the loopback fixture API',
    );

    const author = await createVerifiedAccount('e2eeditheldread');
    const token = await tokenFor(author);
    const original = `Original held-read body ${Date.now()}`;
    const revised = `Confirmed held-read body ${Date.now()}`;
    const otherText = `Independent post ${Date.now()}`;
    const marker = `Refresh witness ${Date.now()}`;
    const create = (body: string) =>
      apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', { body, audience: 'PUBLIC' });
    const post = await create(original);
    const other = await create(otherText);
    await signIn(page, author);
    // App Router transitions can briefly keep a hidden copy of the streamed post in the DOM.
    const visibleText = (text: string | RegExp) =>
      page.getByText(text, { exact: typeof text === 'string' }).filter({ visible: true });
    const visit = await page.goto(`/p/${post.id}`);
    expect(visit?.ok()).toBe(true);
    await expect(visibleText(original)).toBeVisible();
    const thread = page.getByRole('main').locator('section[aria-labelledby="comments-heading"]');
    await expect(thread).toBeVisible();
    await expect(visibleText(/^edited/)).toHaveCount(0);
    const target = new URL(page.url());
    expect(local(target)).toBe(true);
    expect(target.pathname).toBe(`/p/${post.id}`);

    const exact = (url: URL) => url.origin === target.origin && url.pathname === target.pathname;
    const rscRead = (request: Request) =>
      request.method() === 'GET' &&
      Object.hasOwn(request.headers(), 'rsc') &&
      !Object.hasOwn(request.headers(), 'next-router-prefetch') &&
      !Object.hasOwn(request.headers(), 'next-router-segment-prefetch');
    let releaseRead: () => void = () => undefined;
    const release = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const editAction = (request: Request) =>
      request.method() === 'POST' && Object.hasOwn(request.headers(), 'next-action');
    let actions = 0;
    const heldReads = new Set<Request>();
    const continuedReads = new Set<Request>();
    let holdExpired = false;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    const finishBounded = async <T>(pending: Promise<T>, label: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} did not finish`)), 15_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    const hold = async (route: Route) => {
      const request = route.request();
      if (editAction(request)) {
        actions++;
      } else if (actions > 0 && rscRead(request)) {
        heldReads.add(request);
        holdTimer ??= setTimeout(() => {
          holdExpired = true;
          releaseRead();
        }, 40_000);
        await release;
      }
      // Deliver the real request and its real response unchanged; this is not a stub or replay.
      await route.fallback();
      if (heldReads.has(request)) continuedReads.add(request);
    };

    await page.route(exact, hold);
    try {
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Edit post' });
      await dialog.getByLabel('Post text').fill(revised);
      await dialog.getByLabel('Location').fill('Pune');
      await dialog.getByLabel('How are you feeling?').selectOption('GRATEFUL');
      const [savedAction] = await Promise.all([
        page.waitForResponse(
          (response) => exact(new URL(response.url())) && editAction(response.request()),
          { timeout: 15_000 },
        ),
        dialog.getByRole('button', { name: 'Save', exact: true }).click(),
      ]);
      expect(savedAction.ok()).toBe(true);
      // The explicit receipt and closed dialog precede the separate route read. The durable
      // API read and visible projection establish Save success while the latter is held.
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      await expect.poll(() => heldReads.size, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(actions).toBe(1);

      const fixtureHeaders = {
        Authorization: `Bearer ${token}`,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      };
      const read = async (): Promise<PostView> => {
        const response = await fetch(new URL(`/api/v1/posts/${post.id}`, backend), {
          headers: fixtureHeaders,
          redirect: 'error',
          signal: AbortSignal.timeout(6_000),
        });
        expect(response.status).toBe(200);
        return (await response.json()) as PostView;
      };
      const saved = await read();
      expect(
        matchesFixtureRevision(saved, {
          id: post.id,
          body: revised,
          locationName: 'Pune',
          feeling: 'GRATEFUL',
        }),
      ).toBe(true);
      await expect(visibleText(revised)).toBeVisible();
      await expect(visibleText(original)).toHaveCount(0);
      await expect(visibleText(/feeling grateful · at Pune/)).toBeVisible();
      await expect(visibleText(/^edited/)).toBeVisible();

      // The real post page supplies the comment thread. A newly created fictional marker on this
      // exact post is a positive UI witness for fresh server data, not another browser navigation.
      const created = await fetch(new URL(`/api/v1/posts/${post.id}/comments`, backend), {
        method: 'POST',
        headers: { ...fixtureHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: marker }),
        redirect: 'error',
        signal: AbortSignal.timeout(6_000),
      });
      expect(created.status).toBe(201);
      await created.body?.cancel();
      await expect(thread.getByText(marker, { exact: true })).toHaveCount(0);
      expect(holdExpired).toBe(false);

      const refreshed = page.waitForResponse((response) => heldReads.has(response.request()), {
        timeout: 15_000,
      });
      releaseRead();
      clearTimeout(holdTimer);
      const refresh = await refreshed;
      expect(refresh.ok()).toBe(true);
      await expect
        .poll(() => continuedReads.has(refresh.request()), { timeout: 15_000 })
        .toBe(true);
      // Next may cancel the remaining Flight stream after applying the needed chunks. The real
      // post and exact newly committed comment becoming visible prove the independent read landed.
      await expect(thread.getByText(marker, { exact: true })).toBeVisible();
      await expect(visibleText(revised)).toBeVisible();
      expect(await read()).toMatchObject({ id: post.id, isOwn: true, editedAt: saved.editedAt });
      expect(actions).toBe(1);
    } finally {
      clearTimeout(holdTimer);
      releaseRead();
      if (!page.isClosed()) {
        await finishBounded(page.unroute(exact, hold), 'The test route cleanup');
      }
    }

    await page.goto(`/p/${other.id}`);
    await expect(visibleText(otherText)).toBeVisible();
    await expect(visibleText(marker)).toHaveCount(0);
    await expect(visibleText(revised)).toHaveCount(0);
    await expect(visibleText(/^edited/)).toHaveCount(0);
  });
});
