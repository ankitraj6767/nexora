import { test, expect } from '@playwright/test';
import { call, createAccount, createCreator, signIn, type CreatorAccount } from './helpers/creator';

/**
 * Creator Studio end to end, against the real API: sign-in, every section rendering its real data (or its honest
 * empty or permission state), and the moderation loop — a comment held by the creator's controls appears in the
 * cross-post queue and is approved from it.
 *
 * Needs a running API on a migrated database (see `playwright.config.ts`). Nothing here mocks a response: a panel
 * that renders only because a fixture said so would prove nothing about the studio a creator uses.
 */

/** Creates a public post as `account` and returns its id. */
async function publish(account: CreatorAccount, body: string): Promise<string> {
  const created = await call('/api/v1/posts', {
    method: 'POST',
    token: account.accessToken,
    body: { body, audience: 'PUBLIC' },
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return (created.json as { id: string }).id;
}

test.describe('sign-in', () => {
  test('a creator signs in and sees every section in the navigation', async ({ page }) => {
    const creator = await createCreator('stsign');
    await signIn(page, creator);

    await expect(page.getByText(`@${creator.handle}`).first()).toBeVisible();
    const rail = page.getByRole('navigation', {
      name: 'Sections',
      exact: true,
    });
    await expect(rail).toHaveCount(1);
    for (const label of [
      'Overview',
      'Content',
      'Scheduled',
      'Comments',
      'Library',
      'Pages',
      'Communities',
      'Events',
      'Audience',
      'Profile',
      'Monetization',
    ]) {
      await expect(rail.getByRole('link', { name: label, exact: true })).toBeVisible();
    }
  });

  test('a wrong password is refused on the form, without a session', async ({ page }) => {
    const account = await createAccount('stbad');
    await page.goto('/login');
    await page.getByLabel('Email or username', { exact: true }).fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(`${account.password}-wrong`);
    await page.getByRole('button', { name: /continue/i }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: /sign out/i })).toHaveCount(0);
  });
});

test.describe('sections', () => {
  test('overview and content draw the daily engagement series', async ({ page }) => {
    const creator = await createCreator('steng');
    await publish(creator, 'A post for the engagement chart');
    await signIn(page, creator);

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Engagement per day' })).toBeVisible();
    await expect(page.getByText('Reactions per day', { exact: true })).toBeVisible();
    await expect(page.getByText('Impressions per day', { exact: true })).toBeVisible();
    await expect(page.getByText(/no per-day engagement/i)).toHaveCount(0);

    await page.goto('/content');
    await expect(page.getByRole('heading', { name: 'Engagement per day' })).toBeVisible();
    await expect(page.getByText('A post for the engagement chart')).toBeVisible();
  });

  test('a personal account sees no engagement chart rather than a broken one', async ({ page }) => {
    const personal = await createAccount('stpers');
    await signIn(page, personal);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Hello|Overview/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Engagement per day' })).toHaveCount(0);
  });

  test('comments: a held comment is listed across posts and approved from the queue', async ({
    page,
  }) => {
    const creator = await createCreator('stcom');
    const commenter = await createAccount('stcmt');

    // The API names who is trusted. A fresh account outside Friends is held for review.
    const controls = await call('/api/v1/comments/controls', {
      method: 'PATCH',
      token: creator.accessToken,
      body: { holdForReviewFrom: 'FRIENDS' },
    });
    expect(controls.status).toBe(200);
    const postId = await publish(creator, 'Tell me what you think');
    const comment = await call(`/api/v1/posts/${postId}/comments`, {
      method: 'POST',
      token: commenter.accessToken,
      body: { body: 'Held for the creator to decide' },
    });
    expect(comment.status, JSON.stringify(comment.json)).toBe(201);
    expect(comment.json).toMatchObject({ state: 'HELD' });

    await signIn(page, creator);
    await page.goto('/comments');
    await expect(page.getByRole('heading', { name: 'Comments', level: 1 })).toBeVisible();
    const card = page.getByRole('article', { name: /Held comment from/ });
    await expect(card.getByText('Held for the creator to decide')).toBeVisible();
    await expect(card.getByText(/Held: Your comment settings/)).toBeVisible();
    await expect(card.getByText(/Tell me what you think/)).toBeVisible();

    await card.getByRole('button', { name: 'Approve' }).click();
    await expect(card.getByRole('status')).toHaveText('Approved');
    const heldAfter = await call(`/api/v1/posts/${postId}/comments/held`, {
      token: creator.accessToken,
    });
    expect(heldAfter.status).toBe(200);
    expect(heldAfter.json).toEqual([]);
    await card.getByRole('button', { name: 'Refresh comments' }).click();
    await expect(page.getByRole('heading', { name: 'Nothing waiting' })).toBeVisible();

    // The settings form reflects the stored controls.
    await expect(page.getByLabel('Review before they appear')).toHaveValue('FRIENDS');

    // The approved comment is now a published comment on the post's own page, with its controls.
    await page.goto(`/content/${postId}`);
    await expect(page.getByRole('heading', { name: 'Comments' })).toBeVisible();
    const published = page.getByRole('listitem', { name: /Comment from/ });
    await expect(published.getByText('Held for the creator to decide')).toBeVisible();
    await expect(published.getByRole('button', { name: 'Pin' })).toBeVisible();
    await expect(published.getByRole('button', { name: 'Hide' })).toBeVisible();
    await published.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(published.getByRole('status')).toHaveText('Pinned');
    const ownerThread = await call(`/api/v1/posts/${postId}/comments?sort=NEWEST`, {
      token: creator.accessToken,
    });
    expect(ownerThread.status).toBe(200);
    expect(
      (ownerThread.json as { id: string; state: string; pinned: boolean }[]).find(
        (row) => row.id === (comment.json as { id: string }).id,
      ),
    ).toMatchObject({ state: 'PUBLISHED', pinned: true });
    await published.getByRole('button', { name: 'Refresh comments' }).click();
    await expect(published.getByRole('button', { name: 'Unpin' })).toBeVisible();
    await published.getByRole('button', { name: 'Hide', exact: true }).click();
    await published.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(published.getByRole('status')).toHaveText('Hidden');
    await published.getByRole('button', { name: 'Refresh comments' }).click();
    await expect(page.getByText('Held for the creator to decide')).toHaveCount(0);
    const ownerAfterHide = await call(`/api/v1/posts/${postId}/comments?sort=NEWEST`, {
      token: creator.accessToken,
    });
    expect(ownerAfterHide.status).toBe(200);
    expect((ownerAfterHide.json as { id: string }[]).map((row) => row.id)).not.toContain(
      (comment.json as { id: string }).id,
    );
    const authorAfterHide = await call(`/api/v1/posts/${postId}/comments?sort=NEWEST`, {
      token: commenter.accessToken,
    });
    expect(authorAfterHide.status).toBe(200);
    expect(
      (
        authorAfterHide.json as {
          id: string;
          body: string;
          state: string;
          pendingReview: boolean;
        }[]
      ).find((row) => row.id === (comment.json as { id: string }).id),
    ).toMatchObject({
      body: 'Held for the creator to decide',
      state: 'PUBLISHED',
      pendingReview: false,
    });
  });

  test('comment settings save and come back normalised', async ({ page }) => {
    const creator = await createCreator('stctl');
    await signIn(page, creator);
    await page.goto('/comments');

    await page.getByLabel('Who can comment').selectOption('FOLLOWERS');
    await page.getByLabel('Hold comments containing').fill('Spoiler\nspoiler\nBuy Now');
    await page.getByRole('button', { name: 'Save comment settings' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    await expect(page.getByLabel('Hold comments containing')).toHaveValue('spoiler\nbuy now');
    const current = await call('/api/v1/comments/controls', { token: creator.accessToken });
    expect(current.status).toBe(200);
    expect(current.json).toMatchObject({
      whoCanComment: 'FOLLOWERS',
      blockedKeywords: ['spoiler', 'buy now'],
    });

    await page.reload();
    await expect(page.getByLabel('Who can comment')).toHaveValue('FOLLOWERS');
    await expect(page.getByLabel('Hold comments containing')).toHaveValue('spoiler\nbuy now');
  });

  test('library, profile and monetization render from real data', async ({ page }) => {
    const creator = await createCreator('stlib');
    const links = [
      { url: 'https://example.test/first', label: 'First project' },
      { url: 'https://example.test/second', label: 'Second project' },
    ];
    const seededLinks = await call('/api/v1/users/me/profile', {
      method: 'PATCH',
      token: creator.accessToken,
      body: { links },
    });
    expect(seededLinks.status).toBe(200);
    await signIn(page, creator);

    await page.goto('/library');
    await expect(page.getByRole('heading', { name: 'Media library' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No uploads yet' })).toBeVisible();

    await page.goto('/profile');
    await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
    const accountSummary = page.getByRole('region', { name: 'Account', exact: true });
    await expect(accountSummary.getByText('Post scheduling', { exact: true })).toBeVisible();
    await expect(accountSummary.getByText('Available', { exact: true })).toBeVisible();
    await page.getByLabel('Bio').fill('Making things in public.');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Profile saved.' })).toBeVisible();
    const savedProfile = await call('/api/v1/users/me', { token: creator.accessToken });
    expect(savedProfile.status).toBe(200);
    expect(savedProfile.json).toMatchObject({
      userId: creator.userId,
      isSelf: true,
      canSchedulePosts: true,
      bio: 'Making things in public.',
      links,
    });
    await page.reload();
    await expect(page.getByLabel('Bio')).toHaveValue('Making things in public.');
    await expect(page.getByLabel('Link 1 URL', { exact: true })).toHaveValue(links[0]!.url);
    await page.getByRole('button', { name: 'Remove link 1', exact: true }).click();
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Profile saved.' })).toBeVisible();
    await expect(page.getByLabel('Link 1 URL', { exact: true })).toHaveValue(links[1]!.url);
    await expect(page.getByLabel('Link 1 label', { exact: true })).toHaveValue(links[1]!.label);
    const promoted = await call('/api/v1/users/me', { token: creator.accessToken });
    expect(promoted.status).toBe(200);
    expect(promoted.json).toMatchObject({
      userId: creator.userId,
      websiteUrl: links[1]!.url,
      links: links.slice(1),
      bio: 'Making things in public.',
    });

    await page.goto('/monetization');
    await expect(
      page.getByRole('heading', { name: 'Monetization is not available yet' }),
    ).toBeVisible();
    const checklist = page.getByRole('list', { name: 'Readiness checklist' });
    await expect(checklist.getByText('Creator or business account')).toBeVisible();
    await expect(checklist.getByText('Verified email address')).toBeVisible();
    // A brand-new account is neither old enough nor followed enough, and the page says so plainly.
    await expect(checklist.getByText('Not yet').first()).toBeVisible();
    await expect(checklist.getByText('Not tracked')).toBeVisible();
    await expect(page.getByText(/payout|earnings/i).first()).toBeVisible();
  });

  test('a stale scheduled-posts page can return to the first page', async ({ page }) => {
    const account = await createAccount('stpage');
    await signIn(page, account);
    await page.goto('/content/scheduled?cursor=stale-fixture');
    const main = page.getByRole('main');
    await expect(main.getByRole('alert')).toBeVisible();
    await main.getByRole('button', { name: 'Back to the first page', exact: true }).click();
    await expect(page).toHaveURL(
      (url) => url.pathname === '/content/scheduled' && !url.searchParams.has('cursor'),
    );
    await expect(main.getByRole('heading', { name: 'Nothing scheduled' })).toBeVisible();
    await expect(main.getByRole('alert')).toHaveCount(0);
  });

  test('pages, communities, audience and scheduled still render', async ({ page }) => {
    const creator = await createCreator('stold');
    await signIn(page, creator);
    for (const [path, heading] of [
      ['/pages', /Pages/],
      ['/communities', /Communities/],
      ['/events', /Hosted events/],
      ['/audience', /Audience/],
      ['/content/scheduled', /Scheduled/],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
      if (path === '/audience') {
        await expect(page.getByText('Follower relationships', { exact: true })).toBeVisible();
        await expect(page.getByText('Not unique people', { exact: true })).toBeVisible();
        await expect(page.getByText('Listed page followers', { exact: true })).toBeVisible();
        await expect(page.getByText('Pages listed', { exact: true })).toBeVisible();
      }
    }
  });
});
