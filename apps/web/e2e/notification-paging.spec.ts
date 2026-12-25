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
      (id) => `('${id}','${recipient}','SECURITY_ALERT',CURRENT_TIMESTAMP + interval '1 minute')`,
    ),
    `('${requestId}','${recipient}','COMMUNITY_INVITE',CURRENT_TIMESTAMP + interval '1 minute')`,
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
  const second = await getPage(first.nextCursor!);
  expect(second.items.slice(0, 2).map(({ id }) => id)).toEqual(ids.slice(20));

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
  expect((await getPage(actualCursor!)).items.map(({ id }) => id)).toEqual(
    second.items.map(({ id }) => id),
  );
  await older.click();
  await expect.poll(actualIds).toEqual(second.items.map(({ id }) => id));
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
  await main
    .getByRole('navigation', { name: 'Notification categories' })
    .getByRole('link', { name: 'Requests', exact: true })
    .click();
  await expect(page).toHaveURL(/\/notifications\?tab=requests$/);
  await expect(main.locator(`li[data-track-id="${requestId}"]`)).toBeVisible();
  await expect(main.locator('li[data-track-category="SECURITY_ALERT"]')).toHaveCount(0);
});
