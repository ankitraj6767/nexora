import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';
import type { Page, PostView } from '@/lib/types';
test('current discussion signed older entry, committed lost create and native own/host removal', async ({
  page,
  context,
  browser,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable loopback event discussion only',
  );
  test.slow();
  const host = await createVerifiedAccount('e2eeventdischost'),
    guest = await createVerifiedAccount('e2eeventdiscguest');
  await befriend(host, guest);
  const hostToken = await tokenFor(host),
    token = await tokenFor(guest),
    actor = await userIdFor(token);
  const event = await apiAs<{ id: string }>(hostToken, 'POST', '/api/v1/events', {
    title: 'Synthetic signed discussion event',
    visibility: 'PUBLIC',
    startsAt: new Date(Date.now() + 48 * 3600000).toISOString(),
    timezone: 'UTC',
    online: false,
    locationName: 'Synthetic venue',
  });
  await apiAs(token, 'POST', `/api/v1/events/${event.id}/rsvp`, { status: 'INTERESTED' });
  const route = `/api/v1/events/${event.id}/discussion`;
  const unrelated = await apiAs<PostView>(token, 'POST', '/api/v1/posts', {
    body: 'Unrelated synthetic own post',
    audience: 'PUBLIC',
  });
  for (let i = 0; i < 20; i++)
    await apiAs(token, 'POST', route, {
      body: `Synthetic discussion seed ${String(i).padStart(2, '0')}`,
    });
  const before = await apiAs<Page<PostView>>(token, 'GET', `${route}?limit=20`);
  expect(before.items).toHaveLength(20);
  expect(before.nextCursor).toBeNull();
  await signIn(page, guest);
  await page.goto(`/e/${event.id}`);
  const section = page.locator('main#main section[aria-labelledby="discussion-heading"]'),
    field = section.getByRole('textbox', { name: 'Write in the discussion', exact: true });
  const marker = 'Synthetic committed lost discussion receipt ' + Date.now();
  await field.fill(marker);
  let writes = 0;
  await page.route(`**/e/${event.id}`, async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes(marker)
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const response = await intercepted.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await intercepted.abort('failed');
  });
  const submit = section.getByRole('button', { name: 'Post', exact: true });
  await submit.click();
  await expect(
    section.getByText('We couldn’t confirm this discussion change. Your text is still here.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(field).toHaveValue(marker);
  await expect(submit).toBeDisabled();
  const first = await apiAs<Page<PostView>>(token, 'GET', `${route}?limit=20`);
  expect(first.items).toHaveLength(20);
  expect(first.items.filter((post) => post.body === marker)).toHaveLength(1);
  expect(first.items.find((post) => post.body === marker)).toMatchObject({
    authorId: actor,
    isOwn: true,
    state: 'PUBLISHED',
  });
  expect(writes).toBe(1);
  if (!first.nextCursor) throw Error('Expected actual signed cursor');
  const older = await apiAs<Page<PostView>>(
    token,
    'GET',
    `${route}?limit=20&cursor=${encodeURIComponent(first.nextCursor)}`,
  );
  expect(older.items).toHaveLength(1);
  expect(older.nextCursor).toBeNull();
  const oldest = older.items[0];
  if (!oldest?.body) throw Error('Expected older selected row');
  const opened = context.waitForEvent('page');
  await section
    .getByRole('link', { name: 'Review the current discussion (opens in a new tab)', exact: true })
    .click();
  const review = await opened;
  const fresh = review.locator('main#main section[aria-labelledby="discussion-heading"]');
  await expect(fresh.getByText(marker, { exact: true })).toBeVisible();
  await expect(fresh.getByText(oldest.body, { exact: true })).toHaveCount(0);
  await fresh.getByRole('button', { name: 'Load more', exact: true }).click();
  const row = fresh.locator('ul > li').filter({ hasText: oldest.body });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(
    row.getByText('Delete your post? This cannot be undone.', { exact: true }),
  ).toBeVisible();
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row).toHaveCount(0);
  const afterOwn = await apiAs<Page<PostView>>(token, 'GET', `${route}?limit=20`);
  expect(afterOwn.items).toHaveLength(20);
  expect(afterOwn.items.some((row) => row.id === oldest.id)).toBe(false);
  expect((await apiAs<PostView>(token, 'GET', `/api/v1/posts/${unrelated.id}`)).id).toBe(
    unrelated.id,
  );
  await review.close();
  expect(writes).toBe(1);
  const hostContext = await browser.newContext();
  try {
    const hp = await hostContext.newPage();
    await signIn(hp, host);
    await hp.goto(`/e/${event.id}`);
    const h = hp.locator('main#main section[aria-labelledby="discussion-heading"]');
    const selected = afterOwn.items.find((item) => item.body !== marker);
    if (!selected?.body) throw Error('Expected selected attendee row');
    const target = h.locator('ul > li').filter({ hasText: selected.body });
    await expect(target).toHaveCount(1);
    await target.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(
      target.getByText('Remove this post from the discussion? This cannot be undone.', {
        exact: true,
      }),
    ).toBeVisible();
    await target.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(target).toHaveCount(0);
    const afterHost = await apiAs<Page<PostView>>(token, 'GET', `${route}?limit=20`);
    expect(afterHost.items).toHaveLength(19);
    expect(afterHost.items.some((item) => item.id === selected.id)).toBe(false);
    const hf = h.getByRole('textbox', { name: 'Write in the discussion', exact: true });
    const hostText = 'Synthetic confirmed host discussion reply';
    await hf.fill(hostText);
    await h.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(hf).toHaveValue('');
    await expect(h.getByText('Posted.', { exact: true })).toBeVisible();
    await expect(h.getByText(hostText, { exact: true })).toBeVisible();
    const final = await apiAs<Page<PostView>>(token, 'GET', `${route}?limit=20`);
    expect(final.items).toHaveLength(20);
    expect(final.items.filter((item) => item.body === hostText)).toHaveLength(1);
    expect(final.items.filter((item) => item.body === marker)).toHaveLength(1);
  } finally {
    await hostContext.close();
  }
});
