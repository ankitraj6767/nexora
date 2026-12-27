import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import type { TestAccount } from './helpers/account';
import { apiAs } from './helpers/api';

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

  test('a committed lost private community creation retains permanent address and exact privacy flags for own review', async ({
    page,
    context,
    browser,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic community only',
    );
    const owner = await createVerifiedAccount('cmlostcreate');
    const stranger = await createVerifiedAccount('cmloststranger');
    const token = await tokenFor(owner),
      strangerToken = await tokenFor(stranger);
    const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
    const slug = uniqueSlug('lost-private');
    const title = `Synthetic private community ${Date.now()}`;
    await signIn(page, owner);
    await page.goto('/communities/new');
    const main = page.locator('main#main');
    await main.getByLabel('Name', { exact: true }).fill(title);
    await main.getByLabel('Address', { exact: true }).fill(slug);
    await main.getByLabel('Description (optional)').fill('Disposable private fixture');
    await main.getByRole('radio', { name: /Private/ }).check();
    const approval = main.getByRole('checkbox', { name: /Review join requests/i });
    await expect(approval).toBeChecked();
    await expect(approval).toBeDisabled();
    const invites = main.getByRole('checkbox', { name: /members.*invite/i });
    await invites.uncheck();
    const submit = main.getByRole('button', { name: 'Create community', exact: true });
    let writes = 0;
    await page.route('**/communities/new', async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(slug)) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await submit.click();
    await expect(main.getByRole('alert')).toContainText(
      'We couldn’t confirm whether your community was created.',
    );
    await expect(main.getByLabel('Name', { exact: true })).toHaveValue(title);
    await expect(main.getByLabel('Address', { exact: true })).toHaveValue(slug);
    await expect(main.getByRole('radio', { name: /Private/ })).toBeChecked();
    await expect(approval).toBeChecked();
    await expect(invites).not.toBeChecked();
    await expect(submit).toBeDisabled();
    expect(writes).toBe(1);
    const mine = await apiAs<{
      items: {
        id: string;
        slug: string;
        name: string;
        visibility: string;
        ownerId: string;
        viewerRole: string;
        approvalRequired: boolean;
        memberInviteEnabled: boolean;
        memberCount: number;
      }[];
    }>(token, 'GET', '/api/v1/communities/mine?limit=20');
    const actual = mine.items.filter((row) => row.slug === slug);
    expect(actual).toHaveLength(1);
    expect(actual[0]).toMatchObject({
      slug,
      name: title,
      visibility: 'PRIVATE',
      ownerId: me.userId,
      viewerRole: 'OWNER',
      approvalRequired: true,
      memberInviteEnabled: false,
      memberCount: 1,
    });
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review your communities (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    await expect(
      review
        .locator('main#main section[aria-labelledby="mine-heading"]')
        .getByRole('link', { name: title, exact: true }),
    ).toBeVisible();
    await review.close();
    const strangerContext = await browser.newContext();
    try {
      const visitor = await strangerContext.newPage();
      await signIn(visitor, stranger);
      await visitor.goto(`/c/${slug}`);
      await expect(visitor.locator('main#main').getByText(title, { exact: true })).toHaveCount(0);
      const response = await fetch(`${API_URL}/api/v1/communities/by-slug/${slug}`, {
        headers: {
          Authorization: `Bearer ${strangerToken}`,
          'X-Nexora-Platform': 'web',
          'X-Nexora-App-Version': '0.1.0',
        },
      });
      expect(response.status).toBe(404);
    } finally {
      await strangerContext.close();
    }
    expect(writes).toBe(1);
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

    // Exact creation receipt opens the permanent confirmed community address.
    await page.waitForURL(new RegExp(`/c/${slug}$`), { timeout: 30_000 });
    const main = page.locator('main#main');
    await expect(
      main.getByRole('heading', { name: 'Owner Test Community', level: 1 }),
    ).toBeVisible();
    await expect(main.getByText('You are a owner', { exact: true })).toBeVisible();
    const token = await tokenFor(account);
    const created = await apiAs<{
      slug: string;
      name: string;
      viewerRole: string;
      visibility: string;
      approvalRequired: boolean;
      memberInviteEnabled: boolean;
    }>(token, 'GET', `/api/v1/communities/by-slug/${slug}`);
    expect(created).toMatchObject({
      slug,
      name: 'Owner Test Community',
      viewerRole: 'OWNER',
      visibility: 'PUBLIC',
      approvalRequired: false,
      memberInviteEnabled: true,
    });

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
    await expect(
      page.getByRole('main').getByText('A community’s address is permanent.'),
    ).toBeVisible();
  });

  test('owner exact sparse settings clear optional text, force private approval, and a lost second save keeps its draft for review', async ({
    page,
    context,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic community settings only',
    );
    const owner = await createVerifiedAccount('cmsettingsowner'),
      stranger = await createVerifiedAccount('cmsettingsstranger');
    const token = await tokenFor(owner),
      strangerToken = await tokenFor(stranger);
    const slug = uniqueSlug('settings');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic settings original',
      description: 'Original details',
      visibility: 'PUBLIC',
      postApprovalRequired: true,
    });
    await apiAs(token, 'PATCH', `/api/v1/communities/${community.id}`, {
      category: 'Original category',
    });
    await signIn(page, owner);
    const path = `/c/${slug}/manage`;
    await page.goto(path);
    const main = page.locator('main#main');
    const name = main.getByLabel('Name', { exact: true }),
      description = main.getByLabel('Description', { exact: true }),
      category = main.getByLabel('Category', { exact: true });
    const approval = main.getByRole('checkbox', { name: /Review join requests/i }),
      invites = main.getByRole('checkbox', { name: /Members can invite people/i });
    const save = main.getByRole('button', { name: 'Save settings', exact: true });
    await description.fill('');
    await category.fill('');
    await main.getByRole('radio', { name: /Private/ }).check();
    await expect(approval).toBeChecked();
    await invites.uncheck();
    await save.click();
    await expect(main.getByText('Saved.', { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
    const first = await apiAs<{
      visibility: string;
      approvalRequired: boolean;
      description?: string;
      category?: string;
      memberInviteEnabled: boolean;
      postApprovalRequired: boolean;
    }>(token, 'GET', `/api/v1/communities/${community.id}`);
    expect(first).toMatchObject({
      visibility: 'PRIVATE',
      approvalRequired: true,
      memberInviteEnabled: false,
      postApprovalRequired: true,
    });
    expect(first.description ?? null).toBeNull();
    expect(first.category ?? null).toBeNull();
    const blocked = await fetch(`${API_URL}/api/v1/communities/by-slug/${slug}`, {
      headers: {
        Authorization: `Bearer ${strangerToken}`,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      },
    });
    expect(blocked.status).toBe(404);

    const draft = 'Synthetic settings revised';
    await name.fill(draft);
    await expect(save).toBeEnabled();
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(draft)) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await save.click();
    await expect(main.getByRole('alert')).toContainText(
      'We couldn’t confirm your community settings.',
    );
    await expect(name).toHaveValue(draft);
    await expect(save).toBeDisabled();
    expect(writes).toBe(1);
    const current = await apiAs<{
      name: string;
      visibility: string;
      approvalRequired: boolean;
      memberInviteEnabled: boolean;
      postApprovalRequired: boolean;
    }>(token, 'GET', `/api/v1/communities/${community.id}`);
    expect(current).toMatchObject({
      name: draft,
      visibility: 'PRIVATE',
      approvalRequired: true,
      memberInviteEnabled: false,
      postApprovalRequired: true,
    });
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review current settings (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    await expect(review.locator('main#main').getByLabel('Name', { exact: true })).toHaveValue(
      draft,
    );
    await review.close();
    expect(writes).toBe(1);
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
      await expect(page.getByRole('main').getByText('Everybody can see this.')).toBeVisible();

      // Contents are readable: the members section renders rather than the members-only panel.
      await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Members only' })).toHaveCount(0);

      // Rules are readable, as they are at every visibility level.
      await expect(page.getByRole('main').getByText('Be kind')).toBeVisible();

      // A non-member of a public community joins immediately rather than asking.
      await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
      await expect(
        page.getByRole('main').getByRole('button', { name: 'Invite people', exact: true }),
      ).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('native announcement creation confirms exact current notice; a lost second receipt preserves its draft and requires a fresh review', async ({
    page,
    context,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic announcement receipt only',
    );
    const owner = await createVerifiedAccount('cmannounceown'),
      token = await tokenFor(owner),
      slug = uniqueSlug('announcement');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic announcements',
      visibility: 'PRIVATE',
    });
    const path = `/c/${slug}`,
      apiPath = `/api/v1/communities/${community.id}/announcements?limit=20`;
    type Notice = {
      id: string;
      communityId: string;
      body: string;
      createdBy: string;
      postId?: string | null;
      pinnedUntil?: string | null;
    };
    await signIn(page, owner);
    await page.goto(path);
    const main = page.locator('main#main'),
      section = main.locator('section[aria-labelledby="announcements-heading"]');
    const field = section.getByLabel('Post an announcement', { exact: true }),
      submit = section.getByRole('button', { name: 'Post', exact: true });
    const first = 'Synthetic confirmed announcement';
    await field.fill(first);
    const document = page.waitForResponse(
      (response) =>
        response.request().isNavigationRequest() &&
        response.request().resourceType() === 'document' &&
        new URL(response.url()).pathname === path,
    );
    await submit.click();
    expect((await document).status()).toBe(200);
    await expect(section.getByText(first, { exact: true })).toBeVisible();
    const known = await apiAs<Notice[]>(token, 'GET', apiPath);
    expect(known).toHaveLength(1);
    expect(known[0]).toMatchObject({ body: first, communityId: community.id });
    expect(known[0]?.pinnedUntil ?? null).toBeNull();
    expect(known[0]?.postId ?? null).toBeNull();
    const draft = 'Synthetic committed lost announcement';
    await field.fill(draft);
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(draft)) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await submit.click();
    await expect(
      main
        .getByRole('alert')
        .getByText(
          'We couldn’t confirm this announcement change. Do not repeat it before reviewing the current announcements.',
          { exact: true },
        ),
    ).toBeVisible();
    await expect(field).toHaveValue(draft);
    await expect(submit).toBeDisabled();
    expect(writes).toBe(1);
    const current = await apiAs<Notice[]>(token, 'GET', apiPath);
    expect(current).toHaveLength(2);
    expect(current.filter((row) => row.body === draft)).toHaveLength(1);
    expect(current.find((row) => row.body === first)?.id).toBe(known[0]?.id);
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review current announcements (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    try {
      const reviewSection = review
        .locator('main#main')
        .locator('section[aria-labelledby="announcements-heading"]');
      await expect(reviewSection.getByText(draft, { exact: true })).toBeVisible();
      await expect(reviewSection.getByText(first, { exact: true })).toBeVisible();
      await expect(field).toHaveValue(draft);
      expect(writes).toBe(1);
    } finally {
      await review.close();
    }
  });

  test('lost native removal receipt does not infer removal from stale UI or replay selected announcement; current review confirms absence', async ({
    page,
    context,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic announcement receipt only',
    );
    const owner = await createVerifiedAccount('cmannounceremove'),
      token = await tokenFor(owner),
      slug = uniqueSlug('announcement-remove');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic announcement removal',
      visibility: 'PUBLIC',
    });
    const path = `/c/${slug}`,
      apiPath = `/api/v1/communities/${community.id}/announcements`,
      body = 'Synthetic selected removal notice';
    const notice = await apiAs<{ id: string; body: string }>(token, 'POST', apiPath, { body });
    expect(notice.body).toBe(body);
    await signIn(page, owner);
    await page.goto(path);
    const main = page.locator('main#main'),
      section = main.locator('section[aria-labelledby="announcements-heading"]'),
      row = section.getByRole('listitem').filter({ hasText: body });
    await row.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(
      row.getByText('Remove this announcement for everybody?', { exact: true }),
    ).toBeVisible();
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(notice.id)) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await row.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(
      main
        .getByRole('alert')
        .getByText(
          'We couldn’t confirm this announcement change. Do not repeat it before reviewing the current announcements.',
          { exact: true },
        ),
    ).toBeVisible();
    await expect(row.getByText(body, { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Remove', exact: true })).toBeDisabled();
    expect(writes).toBe(1);
    expect(await apiAs<unknown[]>(token, 'GET', `${apiPath}?limit=20`)).toEqual([]);
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review current announcements (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    try {
      const reviewSection = review
        .locator('main#main')
        .locator('section[aria-labelledby="announcements-heading"]');
      await expect(reviewSection.getByText('No announcements yet.', { exact: true })).toBeVisible();
      await expect(reviewSection.getByText(body, { exact: true })).toHaveCount(0);
      expect(writes).toBe(1);
    } finally {
      await review.close();
    }
  });

  test('community native pin receipt reconciles the exact visible list without losing a draft; a lost unpin remains review-only', async ({
    page,
    context,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic pin receipt only',
    );
    const owner = await createVerifiedAccount('cmpinowner'),
      token = await tokenFor(owner),
      slug = uniqueSlug('pin-receipt');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic community pin',
      visibility: 'PUBLIC',
    });
    const body = 'Synthetic exact community pin target',
      postId = await postToCommunity(owner, community.id, body);
    const apiPath = `/api/v1/communities/${community.id}/pins`,
      path = `/c/${slug}`;
    await signIn(page, owner);
    await page.goto(path);
    const main = page.locator('main#main'),
      draft = main.getByLabel('Post to this community', { exact: true });
    const retained = 'Unsubmitted synthetic community draft';
    await draft.fill(retained);
    const target = main.getByRole('listitem').filter({ hasText: body });
    await target
      .getByRole('button', { name: 'Pin this post to the top of the community', exact: true })
      .click();
    await expect(
      main
        .getByRole('status')
        .getByText('Pin change confirmed. Review the current pins.', { exact: true }),
    ).toBeVisible();
    const pins = await apiAs<{ id: string }[]>(token, 'GET', apiPath);
    expect(pins.map((p) => p.id)).toEqual([postId]);
    await expect(draft).toHaveValue(retained);
    // A Next Flight may be discarded after the receipt; the explicit fresh review reads the
    // authorized native list independently without replacing the original unsent draft.
    const firstReviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review current pins (opens in a new tab)', exact: true })
      .click();
    const firstReview = await firstReviewPromise;
    try {
      const pinnedMain = firstReview.locator('main#main'),
        pinnedList = pinnedMain.getByRole('list', { name: 'Pinned', exact: true }),
        pinnedRow = pinnedList.getByRole('listitem').filter({ hasText: body });
      await expect(pinnedRow.getByText(body, { exact: true })).toBeVisible();
      await expect(pinnedMain.getByText(body, { exact: true })).toHaveCount(1);
      await expect(draft).toHaveValue(retained);
      expect((await apiAs<{ id: string }[]>(token, 'GET', apiPath)).map((p) => p.id)).toEqual([
        postId,
      ]);
      let writes = 0;
      await firstReview.route(`**${path}`, async (route) => {
        if (route.request().method() !== 'POST' || !route.request().postData()?.includes(postId)) {
          await route.continue();
          return;
        }
        writes++;
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        await route.abort('failed');
      });
      await pinnedRow.getByRole('button', { name: 'Unpin this post', exact: true }).click();
      await expect(
        pinnedMain
          .getByRole('alert')
          .getByText(
            'We couldn’t confirm this pin change. Review the current pins before taking another action.',
            { exact: true },
          ),
      ).toBeVisible();
      await expect(pinnedRow.getByText(body, { exact: true })).toBeVisible();
      await expect(
        pinnedRow.getByRole('button', { name: 'Unpin this post', exact: true }),
      ).toBeDisabled();
      expect(await apiAs<unknown[]>(token, 'GET', apiPath)).toEqual([]);
      await expect(draft).toHaveValue(retained);
      expect(writes).toBe(1);
      const reviewPromise = context.waitForEvent('page');
      await pinnedMain
        .getByRole('link', { name: 'Review current pins (opens in a new tab)', exact: true })
        .click();
      const review = await reviewPromise;
      try {
        const reviewMain = review.locator('main#main');
        await expect(reviewMain.getByRole('list', { name: 'Pinned', exact: true })).toHaveCount(0);
        await expect(reviewMain.getByText(body, { exact: true })).toBeVisible();
        await expect(
          reviewMain.getByRole('listitem').filter({ hasText: body }).getByRole('button', {
            name: 'Pin this post to the top of the community',
            exact: true,
          }),
        ).toBeVisible();
        await expect(draft).toHaveValue(retained);
        expect(writes).toBe(1);
      } finally {
        await review.close();
      }
    } finally {
      await firstReview.close();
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
      await expect(
        page.getByRole('main').getByText('The shell of this is public on purpose.'),
      ).toBeVisible();
      await expect(page.getByRole('main').getByText('Read the rules first')).toBeVisible();

      // The withheld half, rendered as an explanation rather than an error.
      await expect(page.getByRole('heading', { name: 'Members only' })).toBeVisible();
      // The roster preview must be absent — the page must not have requested it and rendered a partial list.
      await expect(page.getByRole('link', { name: 'See all' })).toHaveCount(0);

      // And going straight to the roster URL is refused with the same explanation, not a crash. A link can be
      // shared, bookmarked, or followed after leaving, so the 403 has to be handled rather than merely avoided.
      await page.goto(`/c/${slug}/members`);
      await expect(
        page.getByRole('main').getByText('Members are visible to members'),
      ).toBeVisible();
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

  test('joining and leaving a public community confirms current membership', async ({
    browser,
  }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmjoinown');
    const joiner = await createVerifiedAccount('cmjoiner');
    const slug = uniqueSlug('joinable');

    const community = await createCommunity(owner, {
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
      await expect(page.getByRole('main').getByText('You are in.')).toBeVisible({
        timeout: 20_000,
      });

      await page.reload();
      await expect(page.getByRole('main').getByText('You are a member')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();
      const token = await tokenFor(joiner);
      const read = () =>
        apiAs<{ viewerRole?: string }>(token, 'GET', `/api/v1/communities/${community.id}`);
      expect((await read()).viewerRole).toBe('MEMBER');
      await page.getByRole('button', { name: 'Leave', exact: true }).click();
      await expect(page.getByText('Leave this community?', { exact: true })).toBeVisible();
      expect((await read()).viewerRole).toBe('MEMBER');
      await page.getByRole('button', { name: 'Leave', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
      expect((await read()).viewerRole ?? null).toBeNull();
      await page.reload();
      await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Leave', exact: true })).toHaveCount(0);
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
        applicantPage.getByRole('main').getByText('Request sent. A moderator will review it.'),
      ).toBeVisible({ timeout: 20_000 });

      // The moderator sees it in the queue and can approve it.
      const ownerPage = await ownerContext.newPage();
      await signIn(ownerPage, owner);
      await ownerPage.goto(`/c/${slug}/moderation`);

      await expect(ownerPage.getByRole('heading', { name: 'Join requests' })).toBeVisible();
      await expect(ownerPage.getByRole('main').getByText(`@${applicant.handle}`)).toBeVisible({
        timeout: 20_000,
      });

      await ownerPage.getByRole('button', { name: 'Approve' }).click();

      // The row leaves the queue. Asserted by the applicant's handle disappearing rather than by a confirmation,
      // because the action revalidates this route and the row unmounts as part of the response.
      await expect(ownerPage.getByRole('main').getByText(`@${applicant.handle}`)).toHaveCount(0, {
        timeout: 20_000,
      });

      // And the applicant is now a member.
      await applicantPage.reload();
      await expect(applicantPage.getByRole('main').getByText('You are a member')).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await applicantContext.close();
      await ownerContext.close();
    }
  });

  test('lost exact denial retires the private moderation queue and keeps the applicant out without reissuing a decision', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic moderation decisions only',
    );
    const owner = await createVerifiedAccount('cmdenyown'),
      applicant = await createVerifiedAccount('cmdenyperson');
    const token = await tokenFor(owner),
      applicantToken = await tokenFor(applicant),
      slug = uniqueSlug('deny');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic denial',
      visibility: 'PUBLIC',
      approvalRequired: true,
    });
    await joinCommunity(applicant, community.id);
    const apiPath = `/api/v1/communities/${community.id}`,
      path = `/c/${slug}/moderation`;
    const original = await apiAs<{ items: { id: string; userId: string; state: string }[] }>(
      token,
      'GET',
      `${apiPath}/join-requests?limit=20`,
    );
    expect(original.items).toHaveLength(1);
    const request = original.items[0];
    if (!request) throw new Error('Synthetic request row is missing');
    await signIn(page, owner);
    await page.goto(path);
    const main = page.locator('main#main'),
      row = main.getByRole('listitem').filter({ hasText: `@${applicant.handle}` });
    await row.getByRole('button', { name: 'Deny', exact: true }).click();
    await row.getByLabel('Note (optional)', { exact: true }).fill('Synthetic private note');
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().postData()?.includes(request.id) ||
        !route.request().postData()?.includes('Synthetic private note')
      ) {
        await route.continue();
        return;
      }
      writes++;
      const result = await route.fetch({ maxRedirects: 0 });
      expect(result.status()).toBe(200);
      await route.abort('failed');
    });
    await row.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect(
      main
        .getByRole('alert')
        .getByText(
          'We couldn’t confirm the current moderation change or authority. Review the current moderation page before taking another action.',
          { exact: true },
        ),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(main.getByRole('heading', { name: 'Moderation log', exact: true })).toHaveCount(0);
    expect(writes).toBe(1);
    const current = await apiAs<{ viewerRole?: string; viewerRequestPending: boolean }>(
      applicantToken,
      'GET',
      apiPath,
    );
    expect(current.viewerRole ?? null).toBeNull();
    expect(current.viewerRequestPending).toBe(false);
    const pending = await apiAs<{ items: { id: string }[] }>(
      token,
      'GET',
      `${apiPath}/join-requests?limit=20`,
    );
    expect(pending.items.some((r) => r.id === request.id)).toBe(false);
    await main.getByRole('link', { name: 'Review moderation', exact: true }).click();
    await expect(main.getByText('Nothing waiting.', { exact: true })).toBeVisible();
    expect(writes).toBe(1);
  });

  test('lost active unban receipt retires the old ban view; review shows no membership restored', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic moderation decisions only',
    );
    const owner = await createVerifiedAccount('cmunbanown'),
      member = await createVerifiedAccount('cmunbanperson');
    const token = await tokenFor(owner),
      memberToken = await tokenFor(member),
      target = await apiAs<{ userId: string }>(memberToken, 'GET', '/api/v1/users/me'),
      slug = uniqueSlug('unban');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic unban',
      visibility: 'PUBLIC',
    });
    await joinCommunity(member, community.id);
    const apiPath = `/api/v1/communities/${community.id}`,
      path = `/c/${slug}/moderation`;
    await apiAs(token, 'POST', `${apiPath}/bans`, {
      userId: target.userId,
      reason: 'Synthetic ban',
    });
    const original = await apiAs<{ userId: string; createdAt: string; active: boolean }[]>(
      token,
      'GET',
      `${apiPath}/bans?limit=25`,
    );
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({ userId: target.userId, active: true });
    await signIn(page, owner);
    await page.goto(path);
    const main = page.locator('main#main'),
      bans = main.locator('section[aria-labelledby="bans-heading"]');
    await bans
      .getByRole('button', { name: `Lift the ban on ${member.displayName}`, exact: true })
      .click();
    await expect(bans.getByText(/will not be added back/)).toBeVisible();
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().postData()?.includes(target.userId)
      ) {
        await route.continue();
        return;
      }
      writes++;
      const result = await route.fetch({ maxRedirects: 0 });
      expect(result.status()).toBe(200);
      await route.abort('failed');
    });
    await bans.getByRole('button', { name: 'Lift ban', exact: true }).click();
    await expect(
      main
        .getByRole('alert')
        .getByText(
          'We couldn’t confirm the current moderation change or authority. Review the current moderation page before taking another action.',
          { exact: true },
        ),
    ).toBeVisible();
    await expect(bans).toHaveCount(0);
    expect(writes).toBe(1);
    const current = await apiAs<{ viewerRole?: string; viewerBanned: boolean }>(
      memberToken,
      'GET',
      apiPath,
    );
    expect(current.viewerRole ?? null).toBeNull();
    expect(current.viewerBanned).toBe(false);
    const roster = await apiAs<{ items: { userId: string }[] }>(
      token,
      'GET',
      `${apiPath}/members?limit=30`,
    );
    expect(roster.items.some((r) => r.userId === target.userId)).toBe(false);
    await main.getByRole('link', { name: 'Review moderation', exact: true }).click();
    await expect(bans.getByText('Nobody is banned.', { exact: true })).toBeVisible();
    expect(writes).toBe(1);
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

    // Let the mutation complete normally while holding a separate route refresh.
    // A committed edit must become visible without waiting for that refresh.
    const managePath = `/c/${slug}/manage`;
    let settleRefresh!: () => void;
    const refreshHeld = new Promise<void>((resolve) => {
      settleRefresh = resolve;
    });
    let actionCount = 0;
    let heldReadCount = 0;
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === managePath &&
        request.headers()['next-action']
      ) {
        actionCount++;
      }
    });
    const manageRefresh = (url: URL) => url.pathname === managePath;
    await page.route(manageRefresh, async (route) => {
      if (route.request().method() === 'GET') {
        heldReadCount++;
        await refreshHeld;
      }
      await route.continue();
    });
    try {
      await page.getByRole('button', { name: /Remove rule 2, Second rule/ }).click();
      await page.getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(page.getByRole('main').getByText('Second rule')).toHaveCount(0, {
        timeout: 20_000,
      });
      expect(actionCount).toBe(1);
      await expect.poll(() => heldReadCount).toBeGreaterThan(0);
    } finally {
      settleRefresh();
    }
    await page.unrouteAll({ behavior: 'wait' });
    await page.reload();
    await expect(page.getByRole('main').getByText('Second rule')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Rule 3: Third rule' })).toBeVisible();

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

  test('owner adds and edits an exact rule without renumbering, and a committed lost edit locks the draft until review', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic rule changes only',
    );
    const owner = await createVerifiedAccount('cmruleedit'),
      token = await tokenFor(owner),
      slug = uniqueSlug('rules-edit');
    const community = await createCommunity(owner, {
      slug,
      name: 'Synthetic rule edit',
      visibility: 'PRIVATE',
    });
    await addRule(owner, community.id, 'First');
    await addRule(owner, community.id, 'Second');
    await addRule(owner, community.id, 'Third');
    const rulesPath = `/api/v1/communities/${community.id}/rules`;
    type Rule = { id: string; sortOrder: number; title: string; description?: string | null };
    const original = await apiAs<Rule[]>(token, 'GET', rulesPath);
    const first = original.find((r) => r.title === 'First')!;
    const third = original.find((r) => r.title === 'Third')!;
    await signIn(page, owner);
    const path = `/c/${slug}/manage`;
    await page.goto(path);
    const rules = page
      .locator('main#main')
      .locator('section[aria-labelledby="rules-editor-heading"]');
    await rules.getByLabel('New rule', { exact: true }).fill('Fourth');
    await rules.getByLabel('Detail (optional)', { exact: true }).fill('Original detail');
    await rules.getByRole('button', { name: 'Add rule', exact: true }).click();
    await expect(rules.getByRole('heading', { name: 'Rule 4: Fourth', exact: true })).toBeVisible();
    const created = (await apiAs<Rule[]>(token, 'GET', rulesPath)).find(
      (r) => r.title === 'Fourth',
    )!;
    expect(created).toMatchObject({ sortOrder: 4, description: 'Original detail' });
    await rules.getByRole('button', { name: 'Edit rule 4, Fourth', exact: true }).click();
    await rules.getByLabel('Edit rule title', { exact: true }).fill('Fourth revised');
    await rules.getByLabel('Detail (optional)', { exact: true }).fill('');
    await rules.getByRole('button', { name: 'Save rule', exact: true }).click();
    await expect(
      rules.getByRole('heading', { name: 'Rule 4: Fourth revised', exact: true }),
    ).toBeVisible();
    await expect(rules.getByText('Original detail', { exact: true })).toHaveCount(0);
    const edited = (await apiAs<Rule[]>(token, 'GET', rulesPath)).find((r) => r.id === created.id)!;
    expect(edited).toMatchObject({ id: created.id, sortOrder: 4, title: 'Fourth revised' });
    expect(edited.description ?? null).toBeNull();
    await rules.getByRole('button', { name: 'Edit rule 4, Fourth revised', exact: true }).click();
    const field = rules.getByLabel('Edit rule title', { exact: true }),
      save = rules.getByRole('button', { name: 'Save rule', exact: true });
    await field.fill('Fourth committed lost');
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().postData()?.includes('Fourth committed lost')
      ) {
        await route.continue();
        return;
      }
      writes++;
      const result = await route.fetch({ maxRedirects: 0 });
      expect(result.status()).toBe(200);
      await route.abort('failed');
    });
    await save.click();
    await expect(
      rules
        .getByRole('alert')
        .getByText(
          'We couldn’t confirm this rule change. Review the current rules before trying again.',
          { exact: true },
        ),
    ).toBeVisible();
    await expect(field).toHaveValue('Fourth committed lost');
    await expect(save).toBeDisabled();
    expect(writes).toBe(1);
    const committed = await apiAs<Rule[]>(token, 'GET', rulesPath);
    expect(committed.find((r) => r.id === created.id)).toMatchObject({
      id: created.id,
      sortOrder: 4,
      title: 'Fourth committed lost',
    });
    expect(committed.find((r) => r.id === first.id)).toMatchObject(first);
    expect(committed.find((r) => r.id === third.id)).toMatchObject(third);
    const reviewDocument = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.request().isNavigationRequest() &&
        response.request().resourceType() === 'document' &&
        new URL(response.url()).pathname === path,
    );
    await rules.getByRole('link', { name: 'Review current rules', exact: true }).click();
    expect((await reviewDocument).status()).toBe(200);
    await expect(
      rules.getByRole('heading', { name: 'Rule 4: Fourth committed lost', exact: true }),
    ).toBeVisible();
    expect(writes).toBe(1);
  });

  test('owner confirms precise member promotion and demotion, then a lost ban receipt retires the whole old roster', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic roster moderation only',
    );
    const owner = await createVerifiedAccount('cmroleowner'),
      member = await createVerifiedAccount('cmroleperson');
    const token = await tokenFor(owner),
      memberToken = await tokenFor(member),
      target = await apiAs<{ userId: string }>(memberToken, 'GET', '/api/v1/users/me');
    const slug = uniqueSlug('member-role'),
      community = await createCommunity(owner, {
        slug,
        name: 'Synthetic roster',
        visibility: 'PUBLIC',
      });
    await joinCommunity(member, community.id);
    await signIn(page, owner);
    const path = `/c/${slug}/members`,
      apiPath = `/api/v1/communities/${community.id}`;
    await page.goto(path);
    const main = page.locator('main#main'),
      row = main.getByRole('listitem').filter({ hasText: `@${member.handle}` });
    const roster = () =>
      apiAs<{ items: { userId: string; role: string }[] }>(
        token,
        'GET',
        `${apiPath}/members?limit=30`,
      );
    const promote = row.getByRole('button', { name: 'Make moderator', exact: true });
    await promote.click();
    await expect(row.getByText(/will be able to moderate other members/)).toBeVisible();
    await promote.click();
    await expect(row.getByText('Moderator', { exact: true })).toBeVisible();
    expect((await roster()).items.find((r) => r.userId === target.userId)).toMatchObject({
      role: 'MODERATOR',
    });
    const demote = row.getByRole('button', { name: 'Make member', exact: true });
    await demote.click();
    await expect(row.getByText(/will lose moderator controls/)).toBeVisible();
    await demote.click();
    await expect(row.getByRole('button', { name: 'Make moderator', exact: true })).toBeVisible();
    expect((await roster()).items.find((r) => r.userId === target.userId)).toMatchObject({
      role: 'MEMBER',
    });
    await row.getByRole('button', { name: /^Ban .* from this community$/ }).click();
    await row.getByLabel('Reason (optional)', { exact: true }).fill('Synthetic reason');
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().postData()?.includes(target.userId) ||
        !route.request().postData()?.includes('Synthetic reason')
      ) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await row.getByRole('button', { name: 'Ban', exact: true }).click();
    await expect(
      main
        .getByRole('alert')
        .getByText(
          'We couldn’t confirm the current member change or moderation authority. Review the current members before taking another action.',
          { exact: true },
        ),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(main.getByRole('button', { name: /^Transfer ownership to/ })).toHaveCount(0);
    expect(writes).toBe(1);
    expect((await roster()).items.some((r) => r.userId === target.userId)).toBe(false);
    const bans = await apiAs<{ userId: string; reason: string; active: boolean }[]>(
      token,
      'GET',
      `${apiPath}/bans`,
    );
    expect(bans.find((r) => r.userId === target.userId)).toMatchObject({
      userId: target.userId,
      reason: 'Synthetic reason',
      active: true,
    });
    await main.getByRole('link', { name: 'Review members', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Members', exact: true })).toBeVisible();
    await expect(main.getByRole('listitem').filter({ hasText: `@${owner.handle}` })).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(writes).toBe(1);
  });

  for (const lost of [false, true]) {
    test(`owner can transfer a community to the exact member with typed confirmation (${lost ? 'lost receipt review' : 'confirmed receipt'})`, async ({
      page,
    }) => {
      test.slow();
      test.skip(
        Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
          !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
        'Disposable synthetic ownership transfer only',
      );
      const owner = await createVerifiedAccount('cmtransferowner'),
        recipient = await createVerifiedAccount('cmtransferrecipient');
      const ownerToken = await tokenFor(owner),
        recipientToken = await tokenFor(recipient);
      const target = await apiAs<{ userId: string }>(recipientToken, 'GET', '/api/v1/users/me');
      const slug = uniqueSlug('transfer');
      const community = await createCommunity(owner, {
        slug,
        name: `Synthetic ownership transfer ${Date.now()}`,
        visibility: 'PUBLIC',
      });
      await joinCommunity(recipient, community.id);
      await signIn(page, owner);
      const path = `/c/${slug}/members`;
      await page.goto(path);
      const main = page.locator('main#main');
      const targetRow = main.getByRole('listitem').filter({ hasText: `@${recipient.handle}` });
      const transfer = targetRow.getByRole('button', { name: /Transfer ownership to/ });
      await expect(transfer).toHaveCount(1);
      await transfer.click();
      const typed = targetRow.getByLabel(`Type @${recipient.handle} to confirm`, { exact: true });
      const confirm = targetRow.getByRole('button', { name: /^Transfer to/ });
      await typed.fill('@wrong-target');
      await expect(confirm).toBeDisabled();
      await typed.fill(`@${recipient.handle}`);
      await expect(confirm).toBeEnabled();
      let writes = 0;
      if (lost) {
        await page.route(`**${path}`, async (route) => {
          if (
            route.request().method() !== 'POST' ||
            !route.request().postData()?.includes(target.userId)
          ) {
            await route.continue();
            return;
          }
          writes++;
          const result = await route.fetch({ maxRedirects: 0 });
          expect(result.status()).toBe(200);
          await route.abort('failed');
        });
      }
      await confirm.click();
      if (lost) {
        await expect(main.getByRole('alert')).toContainText(
          'We couldn’t confirm whether ownership was transferred.',
        );
        await expect(main.getByRole('button', { name: /Transfer ownership to/ })).toHaveCount(0);
        await expect(targetRow).toHaveCount(0);
        expect(writes).toBe(1);
      } else {
        await expect(targetRow.getByText('Owner', { exact: true })).toBeVisible();
      }
      const current = await apiAs<{ id: string; ownerId: string; viewerRole: string }>(
        ownerToken,
        'GET',
        `/api/v1/communities/${community.id}`,
      );
      const newOwner = await apiAs<{ id: string; ownerId: string; viewerRole: string }>(
        recipientToken,
        'GET',
        `/api/v1/communities/${community.id}`,
      );
      expect(current).toMatchObject({
        id: community.id,
        ownerId: target.userId,
        viewerRole: 'MODERATOR',
      });
      expect(newOwner).toMatchObject({
        id: community.id,
        ownerId: target.userId,
        viewerRole: 'OWNER',
      });
      if (lost) await main.getByRole('link', { name: 'Review members', exact: true }).click();
      await expect(targetRow.getByText('Owner', { exact: true })).toBeVisible();
      const oldRow = main.getByRole('listitem').filter({ hasText: `@${owner.handle}` });
      await expect(oldRow.getByText('Moderator', { exact: true })).toBeVisible();
      await expect(main.getByRole('button', { name: /Transfer ownership to/ })).toHaveCount(0);
      if (lost) expect(writes).toBe(1);
    });
  }

  for (const lost of [false, true]) {
    test(`owner closes only the typed community; ${lost ? 'lost receipt retires old private settings' : 'confirmed receipt returns to own communities'}`, async ({
      page,
    }) => {
      test.slow();
      test.skip(
        Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
          !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
        'Disposable synthetic closure only',
      );
      const owner = await createVerifiedAccount('cmcloseowner');
      const token = await tokenFor(owner),
        slug = uniqueSlug('close'),
        name = `Synthetic close ${Date.now()}`;
      const community = await createCommunity(owner, { slug, name, visibility: 'PRIVATE' });
      await addRule(owner, community.id, 'Private synthetic rule');
      await signIn(page, owner);
      const path = `/c/${slug}/manage`;
      await page.goto(path);
      const main = page.locator('main#main');
      await expect(main.getByRole('button', { name: 'Save settings', exact: true })).toBeVisible();
      await main.getByRole('button', { name: 'Close community…', exact: true }).click();
      const typed = main.locator('#close-confirm'),
        confirm = main.getByRole('button', { name: `Close ${name}`, exact: true });
      await typed.fill('wrong-address');
      await expect(confirm).toBeDisabled();
      await typed.fill(slug);
      await expect(confirm).toBeEnabled();
      let writes = 0;
      await page.route(`**${path}`, async (route) => {
        if (
          route.request().method() !== 'POST' ||
          !route.request().postData()?.includes(community.id)
        ) {
          await route.continue();
          return;
        }
        writes++;
        if (!lost) {
          await route.continue();
          return;
        }
        const receipt = await route.fetch({ maxRedirects: 0 });
        expect(receipt.status()).toBe(200);
        await route.abort('failed');
      });
      await confirm.click();
      if (lost) {
        const closureAlert = main.getByRole('alert');
        const message = closureAlert.getByText(
          'We couldn’t confirm whether the community was closed. Review your current communities before taking another action.',
          { exact: true },
        );
        await expect(message).toHaveCount(1);
        await expect(message).toBeVisible();
        const review = closureAlert.getByRole('link', {
          name: 'Review your communities',
          exact: true,
        });
        await expect(review).toBeVisible();
        await expect(review).toHaveAttribute('href', '/communities#mine-heading');
        await expect(main.getByRole('button', { name: 'Save settings', exact: true })).toHaveCount(
          0,
        );
        await expect(main.getByRole('heading', { name: 'Rules', exact: true })).toHaveCount(0);
        await expect(
          main.getByRole('button', { name: 'Close community…', exact: true }),
        ).toHaveCount(0);
        await expect(confirm).toHaveCount(0);
      } else {
        await expect(page).toHaveURL(/\/communities#mine-heading$/);
      }
      expect(writes).toBe(1);
      for (const endpoint of [
        `/api/v1/communities/${community.id}`,
        `/api/v1/communities/by-slug/${slug}`,
      ]) {
        const response = await fetch(`${API_URL}${endpoint}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Nexora-Platform': 'web',
            'X-Nexora-App-Version': '0.1.0',
          },
        });
        expect(response.status).toBe(404);
      }
      if (lost)
        await main.getByRole('link', { name: 'Review your communities', exact: true }).click();
      await expect(page).toHaveURL(/\/communities#mine-heading$/);
      const mine = main.locator('section[aria-labelledby="mine-heading"]');
      await expect(mine).toBeVisible();
      await expect(
        mine.getByText('There are no communities in your current list.', { exact: true }),
      ).toBeVisible();
      await expect(mine.getByRole('link', { name, exact: true })).toHaveCount(0);
      expect(writes).toBe(1);
    });
  }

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
      await expect(page.getByRole('main').getByText('You are a member')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Moderation' })).toHaveCount(0);

      /*
       * And following the URL directly is refused with an explanation rather than a 404. The server uses 403 here
       * deliberately — a member already knows the community exists, so hiding it from them would be incoherent —
       * and this asserts the client honours that distinction instead of collapsing it into "not found".
       */
      await page.goto(`/c/${slug}/moderation`);
      await expect(
        page.getByRole('main').getByText('Moderation tools are for moderators'),
      ).toBeVisible();

      await page.goto(`/c/${slug}/manage`);
      await expect(
        page.getByRole('main').getByText('Only the owner can change settings'),
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });

  // -------------------------------------------------------------------------- posting

  test('a member posts into a community and the post appears', async ({ page }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmpostown');
    const slug = uniqueSlug('posting');
    await createCommunity(owner, {
      slug,
      name: 'Posting Test Community',
      visibility: 'PUBLIC',
    });

    await signIn(page, owner);
    await page.goto(`/c/${slug}`);

    await expect(page.getByRole('main').getByText('No posts yet.')).toBeVisible();
    // The hint states what happens on submit. It has to say "immediately" here, because the
    // button below says "Post" rather than "Send for review" and the two must agree.
    await expect(
      page.getByRole('main').getByText('Visible to people who can see this community.'),
    ).toBeVisible();

    const written = `Posted through the composer. ${Date.now()}`;
    await page.getByLabel('Post to this community').fill(written);
    /*
     * Scoped to the Posts region. The announcement composer's submit button is also called "Post", so an
     * unscoped locator matches two — and that is worth keeping rather than renaming one of them, because both
     * labels are right in their own section. The landmarks exist precisely so this is addressable.
     */
    const posts = page.getByRole('region', { name: 'Posts', exact: true });
    await posts.getByRole('button', { name: 'Post', exact: true }).click();

    await expect(posts.getByText('Posted.', { exact: true })).toBeVisible({ timeout: 30_000 });
    const published = posts.getByRole('article').filter({
      has: page.getByText(written, { exact: true }),
    });
    await expect(published).toBeVisible({ timeout: 30_000 });
    await expect(posts.getByText('No posts yet.')).toHaveCount(0);
    // The composer clears only after the server confirms, so an empty box is itself an assertion.
    await expect(page.getByLabel('Post to this community')).toHaveValue('');

    // The acknowledged card is backed by the actual timeline, not a speculative or duplicate row.
    await page.reload();
    await expect(published).toBeVisible();
    await expect(published).toHaveCount(1);
  });

  test('a non-member is not offered the composer', async ({ browser }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmpnmown');
    const stranger = await createVerifiedAccount('cmpnmstr');
    const slug = uniqueSlug('nocomposer');
    const community = await createCommunity(owner, {
      slug,
      name: 'No Composer Community',
      visibility: 'PUBLIC',
    });
    await postToCommunity(owner, community.id, `Readable by anybody. ${Date.now()}`);

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, stranger);
      await page.goto(`/c/${slug}`);

      /*
       * The composer is withheld rather than shown-and-refused. Offering it would produce a control that fails on
       * submit, after the person has written something — worse than its absence, and the reason the invitation for
       * a non-member says what to do instead.
       */
      const posts = page.getByRole('main').getByRole('region', { name: 'Posts', exact: true });
      await expect(page.getByLabel('Post to this community')).toHaveCount(0);
      await expect(
        posts.getByText('Join this community to post in it.', { exact: true }),
      ).toBeVisible();

      // Reading is a separate question from writing, and a PUBLIC community answers yes to it.
      await expect(posts.getByText('Readable by anybody.')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  /*
   * The privacy property, through a browser.
   *
   * `smoke-communities.sh` asserts the 404 over HTTP. This asserts the thing a UI can get wrong while that stays
   * green: rendering a post's text on a page that should not exist. The post's audience is PUBLIC deliberately —
   * it is the container, not the audience, that must withhold it, and this is the case an `Audience.COMMUNITY`
   * value would have broken.
   */
  test('a PUBLIC post inside a PRIVATE community is invisible to a non-member', async ({
    browser,
  }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmprivown');
    const stranger = await createVerifiedAccount('cmprivstr');
    const slug = uniqueSlug('hidden');
    const community = await createCommunity(owner, {
      slug,
      name: 'Hidden Posting Community',
      visibility: 'PRIVATE',
      approvalRequired: true,
    });
    const secret = `Only members should read this. ${Date.now()}`;
    const postId = await postToCommunity(owner, community.id, secret);

    const ownerContext = await browser.newContext();
    try {
      const ownerPage = await ownerContext.newPage();
      await signIn(ownerPage, owner);
      await ownerPage.goto(`/c/${slug}`);
      await expect(ownerPage.getByRole('main').getByText(secret)).toBeVisible();
    } finally {
      await ownerContext.close();
    }

    const strangerContext = await browser.newContext();
    try {
      const page = await strangerContext.newPage();
      await signIn(page, stranger);

      // The community itself is indistinguishable from one that was never registered.
      await page.goto(`/c/${slug}`);
      await expect(page.getByText(secret)).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Hidden Posting Community' })).toHaveCount(0);

      // And so is the post, on its own permalink. Checked separately because the community page and
      // the post page are different routes with different fetches, and only one of them being gated
      // is a realistic way for this to regress.
      await page.goto(`/p/${postId}`);
      await expect(page.getByText(secret)).toHaveCount(0);
    } finally {
      await strangerContext.close();
    }
  });

  test('a held post is invisible until a moderator approves it', async ({ browser }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmheldown');
    const member = await createVerifiedAccount('cmheldmem');
    const slug = uniqueSlug('reviewed');
    const community = await createCommunity(owner, {
      slug,
      name: 'Reviewed Community',
      visibility: 'PUBLIC',
      postApprovalRequired: true,
    });
    await joinCommunity(member, community.id);

    const held = `Waiting for a moderator. ${Date.now()}`;

    const memberContext = await browser.newContext();
    const ownerContext = await browser.newContext();
    try {
      const memberPage = await memberContext.newPage();
      await signIn(memberPage, member);
      await memberPage.goto(`/c/${slug}`);

      // The composer says what will happen before the click, and the button label agrees with it.
      await expect(
        memberPage.getByRole('main').getByText('This community reviews posts before they appear.'),
      ).toBeVisible();
      await memberPage.getByLabel('Post to this community').fill(held);
      await memberPage.getByRole('button', { name: 'Send for review' }).click();

      /*
       * The confirmation is read from the response rather than inferred from the community's settings, which is
       * what this assertion is really for: the setting can change between render and click, and telling somebody
       * their post is live when it is queued is the failure worth catching.
       */
      await expect(
        memberPage
          .getByRole('main')
          .getByText('Sent for review. A moderator will decide before it appears.'),
      ).toBeVisible({ timeout: 30_000 });

      // Not on the timeline, not even for its own author.
      await expect(memberPage.getByText(held)).toHaveCount(0);

      const ownerPage = await ownerContext.newPage();
      await signIn(ownerPage, owner);
      await ownerPage.goto(`/c/${slug}/moderation`);

      await expect(ownerPage.getByRole('heading', { name: 'Posts awaiting review' })).toBeVisible();
      await expect(ownerPage.getByRole('main').getByText('1 waiting')).toBeVisible();
      await expect(ownerPage.getByRole('main').getByText(held)).toBeVisible();

      await ownerPage.getByRole('button', { name: 'Approve' }).click();
      await expect(ownerPage.getByRole('main').getByText('No posts waiting.')).toBeVisible({
        timeout: 30_000,
      });

      // Only now does it reach the community, and the author can see it.
      await memberPage.goto(`/c/${slug}`);
      await expect(memberPage.getByRole('main').getByText(held)).toBeVisible({ timeout: 30_000 });
    } finally {
      await memberContext.close();
      await ownerContext.close();
    }
  });

  test('rejecting a held post asks first and then removes it', async ({ browser }) => {
    test.slow();

    const owner = await createVerifiedAccount('cmrejown');
    const member = await createVerifiedAccount('cmrejmem');
    const slug = uniqueSlug('rejecting');
    const community = await createCommunity(owner, {
      slug,
      name: 'Rejecting Community',
      visibility: 'PUBLIC',
      postApprovalRequired: true,
    });
    await joinCommunity(member, community.id);
    const doomed = `This one gets rejected. ${Date.now()}`;
    await postToCommunity(member, community.id, doomed);

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, owner);
      await page.goto(`/c/${slug}/moderation`);
      await expect(page.getByRole('main').getByText(doomed)).toBeVisible();

      /*
       * Rejection confirms and approval does not, which is the asymmetry worth pinning. Rejecting deletes the post
       * and does not notify the author, so a mis-tap destroys somebody's writing silently; approving is the
       * recoverable direction and a confirmation there would only train people to dismiss it.
       */
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      await expect(
        page.getByRole('main').getByText(/It is deleted rather than hidden/),
      ).toBeVisible();

      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(
        page.getByRole('main').getByText(/It is deleted rather than hidden/),
      ).toHaveCount(0);
      await expect(page.getByRole('main').getByText(doomed)).toBeVisible();

      // The confirmation panel replaces the action row, so there is exactly one Reject on the page
      // at any moment — the second click is the one that acts.
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      await page.getByRole('button', { name: 'Reject', exact: true }).click();

      await expect(page.getByRole('main').getByText('No posts waiting.')).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByRole('main').getByText(doomed)).toHaveCount(0);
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
    postApprovalRequired?: boolean;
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
      postApprovalRequired: input.postApprovalRequired ?? false,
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

/**
 * Posts into a community over the API, returning the post id.
 *
 * Used only where the *subject* of the test is reading or moderating a post rather than writing one. The composer
 * has its own test that drives the form.
 */
async function postToCommunity(
  account: TestAccount,
  communityId: string,
  body: string,
): Promise<string> {
  const token = await tokenFor(account);
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/posts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
    },
    body: JSON.stringify({ body, audience: 'PUBLIC', communityId }),
  });
  if (response.status !== 201) {
    throw new Error(`Posting to a community failed: ${response.status} ${await response.text()}`);
  }
  const created = (await response.json()) as { id?: string };
  if (!created.id) {
    throw new Error('No id on the created community post');
  }
  return created.id;
}
