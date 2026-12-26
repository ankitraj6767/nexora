import { test, expect } from '@playwright/test';
import { createVerifiedAccount, clearRateLimits, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

async function suggestionPair() {
  const owner = await createVerifiedAccount('e2erecowner');
  clearRateLimits();
  const fan = await createVerifiedAccount('e2erecfan');
  const ownerToken = await tokenFor(owner),
    fanToken = await tokenFor(fan);
  const ownerId = (await apiAs<{ userId: string }>(ownerToken, 'GET', '/api/v1/users/me')).userId;
  const fanId = (await apiAs<{ userId: string }>(fanToken, 'GET', '/api/v1/users/me')).userId;
  await apiAs(fanToken, 'POST', `/api/v1/graph/follows/${ownerId}`);
  return { owner, ownerToken, fan, fanId };
}

test('lost recommendation follow receipt retires control without issuing another mutation or optimistic success', async ({
  page,
}) => {
  const { owner, ownerToken, fan, fanId } = await suggestionPair();
  await signIn(page, owner);
  await page.goto('/discover');
  const main = page.getByRole('main');
  const row = main
    .getByRole('region', { name: 'People you may know' })
    .getByRole('listitem')
    .filter({ hasText: fan.handle });
  await expect(row.getByText('Follows you')).toBeVisible();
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
  await row.getByRole('button', { name: 'Follow', exact: true }).click();
  const review = main.getByRole('link', { name: 'Review suggestions' });
  await expect(review).toBeVisible();
  expect(status).toBe(200);
  const relationship = await apiAs<{ following: boolean; followPending: boolean }>(
    ownerToken,
    'GET',
    `/api/v1/graph/relationship/${fanId}`,
  );
  expect(relationship).toMatchObject({ following: true, followPending: false });
  expect(calls).toBe(1);
  await review.click();
  await expect(main.getByRole('listitem').filter({ hasText: fan.handle })).toHaveCount(0);
  expect(calls).toBe(1);
});

test('a confirmed person dismissal survives both people and creator candidate reads without following', async ({
  page,
}) => {
  const { owner, ownerToken, fan, fanId } = await suggestionPair();
  await signIn(page, owner);
  await page.goto('/discover');
  const main = page.getByRole('main');
  const people = main.getByRole('region', { name: 'People you may know' });
  const row = people.getByRole('listitem').filter({ hasText: fan.handle });
  await expect(row.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
  await row.getByRole('button', { name: /Not interested in/ }).click();
  await expect(people.getByText('Hidden.', { exact: false })).toBeVisible();
  expect(
    await apiAs<{ following: boolean; followPending: boolean }>(
      ownerToken,
      'GET',
      `/api/v1/graph/relationship/${fanId}`,
    ),
  ).toMatchObject({ following: false, followPending: false });
  for (const path of ['/api/v1/recommendations/people', '/api/v1/recommendations/creators']) {
    expect(
      (await apiAs<{ candidateId: string }[]>(ownerToken, 'GET', path)).map(
        (row) => row.candidateId,
      ),
    ).not.toContain(fanId);
  }
  await page.reload();
  await expect(main.getByRole('listitem').filter({ hasText: fan.handle })).toHaveCount(0);
});
