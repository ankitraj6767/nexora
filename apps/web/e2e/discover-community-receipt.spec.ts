import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, clearRateLimits, signIn } from './helpers/account';
import { tokenFor, userIdFor } from './helpers/graph';
import { apiAs } from './helpers/api';

function localOnly() {
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'];
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !loopback.includes(new URL(API_URL).hostname) ||
      !loopback.includes(process.env.NEXORA_REDIS_HOST ?? 'localhost'),
    'Disposable local API and Redis fixtures only',
  );
}
async function setup(approvalRequired: boolean) {
  const creator = await createVerifiedAccount('e2ecommunitysuggest');
  clearRateLimits();
  const owner = await createVerifiedAccount('e2esuggestionmember');
  const creatorToken = await tokenFor(creator),
    ownerToken = await tokenFor(owner),
    creatorId = await userIdFor(creatorToken);
  const name = 'Suggestion ' + Date.now();
  const community = await apiAs<{ id: string; slug: string }>(
    creatorToken,
    'POST',
    '/api/v1/communities',
    {
      slug: 'suggestion-' + owner.handle,
      name,
      visibility: 'PUBLIC',
      approvalRequired,
      postApprovalRequired: false,
    },
  );
  await apiAs(ownerToken, 'POST', `/api/v1/graph/follows/${creatorId}`);
  return { owner, ownerToken, community, name };
}

test('recommended approval community shows exact Requested native membership and no duplicate request', async ({
  page,
}) => {
  localOnly();
  const { owner, ownerToken, community, name } = await setup(true);
  await signIn(page, owner);
  await page.goto('/discover');
  const main = page.getByRole('main');
  const row = main.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(row.getByText('Requested', { exact: true })).toBeVisible();
  const stored = await apiAs<{ viewerRole?: string; viewerRequestPending: boolean }>(
    ownerToken,
    'GET',
    `/api/v1/communities/${community.id}`,
  );
  expect(stored.viewerRole ?? null).toBeNull();
  expect(stored.viewerRequestPending).toBe(true);
  const pending = await apiAs<{ communityId: string }[]>(
    ownerToken,
    'GET',
    '/api/v1/communities/join-requests/mine?limit=50',
  );
  expect(pending.filter((value) => value.communityId === community.id)).toHaveLength(1);
});

test('lost recommendation join receipt retires control and current own membership persists on review', async ({
  page,
}) => {
  localOnly();
  const { owner, ownerToken, community, name } = await setup(false);
  await signIn(page, owner);
  await page.goto('/discover');
  const main = page.getByRole('main');
  const row = main.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
  let calls = 0,
    status = 0;
  await page.route(
    (url) => url.pathname === '/discover',
    async (route) => {
      const request = route.request();
      if (request.method() !== 'POST' || !request.headers()['next-action']) {
        await route.continue();
        return;
      }
      calls++;
      if (calls === 1) {
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        status = response.status();
        await response.dispose();
      }
      await route.abort('failed');
    },
  );
  await row.getByRole('button', { name: 'Join', exact: true }).click();
  const review = main.getByRole('link', { name: 'Review suggestions' });
  await expect(review).toBeVisible();
  expect(status).toBe(200);
  const stored = await apiAs<{ viewerRole: string; viewerRequestPending: boolean }>(
    ownerToken,
    'GET',
    `/api/v1/communities/${community.id}`,
  );
  expect(stored).toMatchObject({ viewerRole: 'MEMBER', viewerRequestPending: false });
  expect(calls).toBe(1);
  await review.click();
  await expect(
    main.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) }),
  ).toHaveCount(0);
  expect(calls).toBe(1);
});
