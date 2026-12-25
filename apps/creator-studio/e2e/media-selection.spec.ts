import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';
import { gradientPng } from './helpers/png';

/** Exercises the authenticated owner library and real storage/media API; never inserts fake READY rows. */
test('creator uses a real ready owned image from the library in an exact private media-only post', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const creator = await createCreator('stmedia');
  const observer = await createAccount('stmedobs');
  const bytes = gradientPng(320, 240);
  const issued = await call('/api/v1/media/tickets', {
    method: 'POST',
    token: creator.accessToken,
    body: { contentType: 'image/png', byteSize: bytes.length },
  });
  expect(issued.status).toBe(201);
  const ticket = issued.json as {
    assetId: string;
    url: string;
    method: string;
    headers: Record<string, string>;
  };
  const headers = Object.fromEntries(
    Object.entries(ticket.headers).filter(
      ([name]) => !['content-length', 'host'].includes(name.toLowerCase()),
    ),
  );
  const put = await fetch(ticket.url, {
    method: ticket.method,
    headers,
    body: new Uint8Array(bytes),
  });
  expect(put.ok).toBe(true);
  const completed = await call(`/api/v1/media/${ticket.assetId}/complete`, {
    method: 'POST',
    token: creator.accessToken,
  });
  expect(completed.status).toBe(200);
  await expect
    .poll(
      async () => {
        const current = await call(`/api/v1/media/${ticket.assetId}`, {
          token: creator.accessToken,
        });
        return current.status === 200
          ? (current.json as { status: string }).status
          : `HTTP ${current.status}`;
      },
      { timeout: 60_000 },
    )
    .toBe('READY');

  await signIn(page, creator);
  await page.goto('/content');
  await page.getByRole('button', { name: 'Choose media from library' }).click();
  const library = page.getByRole('list', { name: 'Available owned media' });
  await expect(library.getByRole('checkbox')).toHaveCount(1);
  await library.getByRole('checkbox').check();
  await expect(page.getByRole('list', { name: 'Selected media' })).toBeVisible();
  await page.getByLabel('Audience', { exact: true }).selectOption('PRIVATE');
  await expect(page.getByLabel('Write a post')).toHaveValue('');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Posted.' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Selected media' })).toHaveCount(0);

  const mine = await call('/api/v1/posts/mine?limit=30', { token: creator.accessToken });
  expect(mine.status).toBe(200);
  const matching = (
    mine.json as {
      id: string;
      authorId: string;
      audience: string;
      state: string;
      media: { id: string }[];
    }[]
  ).filter((post) => post.media.some((media) => media.id === ticket.assetId));
  expect(matching).toHaveLength(1);
  const [post] = matching;
  if (!post) throw new Error('Expected the exact posted media receipt.');
  expect(post).toMatchObject({ authorId: creator.userId, audience: 'PRIVATE', state: 'PUBLISHED' });
  expect(post.media.map((media) => media.id)).toEqual([ticket.assetId]);
  const inaccessible = await call(`/api/v1/posts/${post.id}`, { token: observer.accessToken });
  expect(inaccessible.status).toBe(404);

  // Reopening the picker must not offer the now-attached file again.
  await page.getByRole('button', { name: 'Choose media from library' }).click();
  await expect(page.getByText('No ready, unused files available here.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Available owned media' })).toHaveCount(0);
});
