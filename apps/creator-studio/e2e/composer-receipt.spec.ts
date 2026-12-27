import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

interface Post {
  id: string;
  authorId?: string;
  audience: string;
  body: string;
  state: string;
  scheduledFor?: string;
  isOwn: boolean;
}

/** Real browser composer + real API readback; no mocked receipt or production data. */
test('creator confirms a private post only after the actual API receipt, and another account cannot read it', async ({
  page,
}) => {
  const creator = await createCreator('stpriv');
  const observer = await createAccount('stobserve');
  const body = 'Synthetic studio private post';
  await signIn(page, creator);
  await page.goto('/content');
  const composer = page.getByLabel('Write a post');
  await composer.fill(body);
  await page.getByLabel('Audience', { exact: true }).selectOption('PRIVATE');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Posted.' })).toBeVisible();
  await expect(composer).toHaveValue('');

  const mine = await call('/api/v1/posts/mine?limit=30', { token: creator.accessToken });
  expect(mine.status).toBe(200);
  const matching = (mine.json as Post[]).filter((post) => post.body === body);
  expect(matching).toHaveLength(1);
  const [post] = matching;
  if (!post) throw new Error('Expected one authoritative post receipt.');
  expect(post).toMatchObject({
    authorId: creator.userId,
    audience: 'PRIVATE',
    state: 'PUBLISHED',
    isOwn: true,
  });
  const inaccessible = await call(`/api/v1/posts/${post.id}`, {
    token: observer.accessToken,
  });
  expect(inaccessible.status).toBe(404);
});

test('the scheduled private draft is confirmed with its actual browser timezone instant', async ({
  page,
}) => {
  const creator = await createCreator('stschedule');
  const body = 'Synthetic studio scheduled private post';
  await signIn(page, creator);
  await page.goto('/content');
  await page.getByLabel('Write a post').fill(body);
  await page.getByLabel('Audience', { exact: true }).selectOption('PRIVATE');
  await page.getByLabel('Schedule for later').check();
  const expected = await page.evaluate(() => {
    const target = new Date(Date.now() + 60 * 60 * 1000);
    target.setSeconds(0, 0);
    const pad = (n: number) => String(n).padStart(2, '0');
    const local =
      `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}` +
      `T${pad(target.getHours())}:${pad(target.getMinutes())}`;
    return { local, instant: target.toISOString() };
  });
  await page.getByLabel('Publish at (your local time)').fill(expected.local);
  // This disposable actor's saved tab draft must survive a document reload, preserving the
  // private audience, scheduling intent and exact absolute time before any publication.
  const key = 'nx_studio_draft:v1:' + creator.userId.toLowerCase();
  await expect
    .poll(() =>
      page.evaluate((storageKey) => {
        const raw = sessionStorage.getItem(storageKey);
        if (!raw) return null;
        const stored = JSON.parse(raw) as {
          body?: string;
          audience?: string;
          scheduledFor?: string;
        };
        return { body: stored.body, audience: stored.audience, scheduledFor: stored.scheduledFor };
      }, key),
    )
    .toEqual({ body, audience: 'PRIVATE', scheduledFor: expected.instant });
  await page.reload();
  await expect(page.getByLabel('Write a post')).toHaveValue(body);
  await expect(page.getByLabel('Audience', { exact: true })).toHaveValue('PRIVATE');
  await expect(page.getByLabel('Schedule for later')).toBeChecked();
  await expect(page.getByLabel('Publish at (your local time)')).toHaveValue(expected.local);
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /Scheduled for/ })).toBeVisible();
  await expect(page.getByLabel('Write a post')).toHaveValue('');
  await expect
    .poll(() => page.evaluate((storageKey) => sessionStorage.getItem(storageKey), key))
    .toBeNull();

  const scheduled = await call('/api/v1/posts/scheduled?limit=20', { token: creator.accessToken });
  expect(scheduled.status).toBe(200);
  const matching = (scheduled.json as { items: Post[] }).items.filter((post) => post.body === body);
  expect(matching).toHaveLength(1);
  const [post] = matching;
  if (!post) throw new Error('Expected one authoritative post receipt.');
  expect(post).toMatchObject({
    authorId: creator.userId,
    audience: 'PRIVATE',
    state: 'SCHEDULED',
  });
  expect(new Date(post.scheduledFor ?? '').toISOString()).toBe(expected.instant);
  await page.getByRole('link', { name: 'See scheduled posts' }).click();
  await expect(page.getByText(body, { exact: true })).toBeVisible();
});
