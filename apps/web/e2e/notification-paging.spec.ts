import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Notice = { id: string; category: string; createdAt: string; read: boolean };
type NoticePage = { items: Notice[]; nextCursor: string | null };

test('notification pages traverse exact timestamp ties without mixing categories or losing the read position', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  const container = process.env.NEXORA_PG_CONTAINER;
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname) ||
      process.env.GITHUB_ACTIONS !== 'true' ||
      !container ||
      !/^[a-f0-9]{64}$/.test(container),
    'Requires the disposable GitHub Actions Postgres service and loopback API',
  );

  const owner = await createVerifiedAccount('noticepageowner');
  const token = await tokenFor(owner);
  const recipient = await userIdFor(token);
  expect(recipient).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  await signIn(page, owner);

  // The only DB setup is this fresh synthetic recipient's history. One statement has one
  // timestamp, so UUID tie-breaking is actually required at the 20-row page boundary.
  // Nothing is injected into an HTTP response, and the API and web render real persisted rows.
  const ids = Array.from({ length: 22 }, () => randomUUID())
    .sort()
    .reverse();
  const requestId = randomUUID();
  const values = [
    ...ids.map(
      (id) => `('${id}','${recipient}','SECURITY_ALERT',CURRENT_TIMESTAMP + interval '1 hour')`,
    ),
    `('${requestId}','${recipient}','COMMUNITY_INVITE',CURRENT_TIMESTAMP + interval '1 hour')`,
  ].join(',');
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      container!,
      'psql',
      '-U',
      'nexora',
      '-d',
      'nexora',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `INSERT INTO notifications_notification (id,recipient_id,category,created_at) VALUES ${values}`,
    ],
    { encoding: 'utf8', timeout: 15_000 },
  );

  const getPage = (cursor?: string) =>
    apiAs<NoticePage>(
      token,
      'GET',
      `/api/v1/notifications/page?limit=20&tab=SECURITY${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );

  const first = await getPage();
  expect(first.items.map(({ id }) => id)).toEqual(ids.slice(0, 20));
  expect(new Set(first.items.map(({ createdAt }) => createdAt)).size).toBe(1);
  expect(first.nextCursor).toBeTruthy();
  const fixtureIds = new Set<string>(ids);
  const tiedAt = first.items[0]!.createdAt;
  const seededIds = (all: string[]) => all.filter((id) => fixtureIds.has(id));
  function verifyOlderSnapshot(snapshot: NoticePage) {
    const all = snapshot.items.map(({ id }) => id);
    expect(seededIds(all)).toEqual(ids.slice(20));
    expect(new Set(all).size).toBe(all.length);
    expect(snapshot.items.every((notice) => notice.category === 'SECURITY_ALERT')).toBe(true);
    expect(all).not.toContain(requestId);
    // The verified account may receive its own ordinary login/security alert asynchronously.
    // It must be an older real security row; it must never change or replace the seeded tie rows.
    for (const notice of snapshot.items.filter(({ id }) => !fixtureIds.has(id))) {
      expect(Date.parse(notice.createdAt)).toBeLessThan(Date.parse(tiedAt));
    }
    return all;
  }
  const second = await getPage(first.nextCursor!);
  const baseline = verifyOlderSnapshot(second);

  await page.goto('/notifications?tab=security');
  const main = page.getByRole('main');
  const rows = main.locator('li[data-track-id]');
  const older = main.getByRole('link', { name: 'Older notifications', exact: true });
  const latest = main.getByRole('link', { name: 'Latest notifications', exact: true });
  const actualIds = () =>
    rows.evaluateAll((elements) => elements.map((el) => el.getAttribute('data-track-id')));
  await expect.poll(actualIds).toEqual(first.items.map(({ id }) => id));
  // Signed cursors contain their issuance time; independent reads of the same page
  // need not mint identical bytes. The UI's own opaque cursor must resume the same exact rows.
  const href = await older.getAttribute('href');
  expect(href).toMatch(/^\/notifications\?tab=security&cursor=[A-Za-z0-9_-]+$/);
  const actualCursor = new URL(href!, page.url()).searchParams.get('cursor');
  expect(actualCursor).toBeTruthy();
  const beforeNavigation = verifyOlderSnapshot(await getPage(actualCursor!));
  expect(beforeNavigation).toEqual(expect.arrayContaining(baseline));
  await older.click();
  await expect(page).toHaveURL(new URL(href!, page.url()).href);
  await expect
    .poll(async () => seededIds((await actualIds()).filter((id): id is string => id !== null)))
    .toEqual(ids.slice(20));
  const displayed = (await actualIds()).filter((id): id is string => id !== null);
  expect(new Set(displayed).size).toBe(displayed.length);
  expect(displayed).toEqual(expect.arrayContaining(beforeNavigation));
  const afterNavigation = verifyOlderSnapshot(await getPage(actualCursor!));
  // Every displayed row comes from this exact authenticated signed page, in API order.
  // Later legitimate older alerts may have arrived after the document read.
  expect(afterNavigation.filter((id) => displayed.includes(id))).toEqual(displayed);
  expect(
    await rows.evaluateAll((items) =>
      items.every((item) => item.getAttribute('data-track-category') === 'SECURITY_ALERT'),
    ),
  ).toBe(true);
  const row = main.locator(`li[data-track-id="${ids[20]}"]`);
  await row.getByRole('button', { name: 'Mark as read', exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(
      `/notifications\\?tab=security&cursor=${actualCursor}#notification-description-${ids[20]}$`,
    ),
  );
  await expect(row.getByRole('button', { name: 'Mark as read', exact: true })).toHaveCount(0);
  expect((await getPage(actualCursor!)).items.find(({ id }) => id === ids[20])?.read).toBe(true);
  await latest.click();
  await expect.poll(actualIds).toEqual(first.items.map(({ id }) => id));
  await older.click();
  await expect
    .poll(async () => seededIds((await actualIds()).filter((id): id is string => id !== null)))
    .toEqual(ids.slice(20));
  await main
    .getByRole('navigation', { name: 'Notification categories' })
    .getByRole('link', { name: 'Requests', exact: true })
    .click();
  await expect(page).toHaveURL(/\/notifications\?tab=requests$/);
  await expect(main.locator(`li[data-track-id="${requestId}"]`)).toBeVisible();
  await expect(main.locator('li[data-track-category="SECURITY_ALERT"]')).toHaveCount(0);
});
