import { expect, test } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';
type Row = {
  userId: string;
  handle: string;
  displayName: string;
  completed: boolean;
  viewedAt: string;
};
test('own selected current story viewers render exact permitted rows; foreign frame has no private control and current block omits watcher', async ({
  page,
  browser,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic story viewers',
  );
  const owner = await createVerifiedAccount('storyviewowner'),
    first = await createVerifiedAccount('storywatchfirst'),
    second = await createVerifiedAccount('storywatchsecond');
  await befriend(owner, first);
  await befriend(owner, second);
  const ownerToken = await tokenFor(owner),
    firstToken = await tokenFor(first),
    secondToken = await tokenFor(second);
  const ownerId = await userIdFor(ownerToken),
    firstId = await userIdFor(firstToken),
    secondId = await userIdFor(secondToken);
  const textBody = 'Selected fixture story ' + owner.handle;
  const story = await apiAs<{ id: string; authorId: string; textBody: string }>(
    ownerToken,
    'POST',
    '/api/v1/stories',
    { kind: 'TEXT', textBody, audience: 'FRIENDS' },
  );
  expect(story).toMatchObject({ authorId: ownerId, textBody });
  const path = '/api/v1/stories/' + story.id;
  expect(
    await apiAs<undefined>(firstToken, 'POST', path + '/views', { completed: true }),
  ).toBeUndefined();
  expect(
    await apiAs<undefined>(secondToken, 'POST', path + '/views', { completed: true }),
  ).toBeUndefined();
  const current = () =>
    apiAs<{ items: Row[]; nextCursor: string | null; totalCount: null }>(
      ownerToken,
      'GET',
      path + '/viewers?limit=50',
    );
  const prior = await current();
  expect(prior.items.map((row) => row.userId).sort()).toEqual([firstId, secondId].sort());
  expect(prior.items.every((row) => row.completed)).toBe(true);
  expect(prior.nextCursor).toBeNull();
  expect(prior.totalCount).toBeNull();
  clearRateLimits();
  const forbidden = await fetch(API_URL + path + '/viewers?limit=50', {
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + firstToken,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
  });
  expect(forbidden.status).toBe(404);
  const foreignContext = await browser.newContext();
  try {
    const foreign = await foreignContext.newPage();
    await signIn(foreign, first);
    await foreign.goto('/stories/view/' + story.id);
    const foreignMain = foreign.locator('main#main');
    await expect(foreignMain.getByText(textBody, { exact: true })).toBeVisible();
    await expect(foreignMain.getByRole('button', { name: 'Viewers', exact: true })).toHaveCount(0);
    await expect(
      foreignMain.getByRole('button', { name: 'Delete story', exact: true }),
    ).toHaveCount(0);
  } finally {
    await foreignContext.close();
  }
  await signIn(page, owner);
  await page.goto('/stories/view/' + story.id);
  const main = page.locator('main#main');
  await expect(main.getByText(textBody, { exact: true })).toBeVisible();
  const open = main.getByRole('button', { name: 'Viewers', exact: true });
  await expect(open).toBeEnabled();
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Who viewed this story', exact: true });
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  for (const account of [first, second]) {
    const link = dialog.locator('a[href="/u/' + account.handle + '"]');
    await expect(link).toHaveCount(1);
    await expect(link).toBeVisible();
    await expect(link.getByText(account.displayName, { exact: true })).toBeVisible();
    await expect(link).toHaveAttribute('href', '/u/' + account.handle);
  }
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(
    await apiAs<undefined>(ownerToken, 'POST', '/api/v1/graph/blocks/' + secondId),
  ).toBeUndefined();
  const updated = await current();
  expect(updated.items.map((row) => row.userId)).toEqual([firstId]);
  expect(updated.nextCursor).toBeNull();
  expect(updated.totalCount).toBeNull();
  await open.click();
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  const remaining = dialog.locator('a[href="/u/' + first.handle + '"]');
  await expect(remaining).toHaveCount(1);
  await expect(remaining).toBeVisible();
  await expect(remaining.getByText(first.displayName, { exact: true })).toBeVisible();
  await expect(dialog.locator('a[href="/u/' + second.handle + '"]')).toHaveCount(0);
});
