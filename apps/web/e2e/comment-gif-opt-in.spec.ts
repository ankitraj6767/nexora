import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
import type { CommentView, MetaConfig } from '@/lib/types';

// A tiny original synthetic 32x32, two-frame GIF (160ms/240ms), no provider assets.
const syntheticGif = Buffer.from(
  'R0lGODlhIAAgAIEAAABa5gAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAEAAAACwAAAAAIAAgAAAINQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJUmRAACH5BAEYAAEALAAAAAAgACAAgeaqAAAAAAAAAAAAAAg1AAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWLGDNq3Mixo8ePIEOKHEmypMmTKFOqXMlSZEAAOw==',
  'base64',
);

test('explicit synthetic GIF opt-in enables real upload, exact GIF-only comment and manual original playback', async ({
  page,
}) => {
  test.skip(
    process.env.NEXORA_GIF_COMMENTS_E2E !== '1' ||
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Explicit opt-in disposable loopback GIF-storage fixture only; never enables the capability',
  );
  test.slow();
  const config = await apiAs<MetaConfig>(null, 'GET', '/api/v1/meta/config');
  expect(config.capabilities?.gifComments).toBe(true);
  const writer = await createVerifiedAccount('e2egifcomment');
  const token = await tokenFor(writer);
  const ownerId = await userIdFor(token);
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body: 'Synthetic GIF-only comment post',
    audience: 'PUBLIC',
  });
  await signIn(page, writer);
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main#main');
  const field = main.getByRole('textbox', { name: 'Write a comment', exact: true });
  await expect(field).toBeVisible();
  await expect(field).toHaveValue('');
  await main.getByRole('button', { name: 'Add GIF', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a GIF', exact: true });
  await expect(dialog).toBeVisible();
  const filePromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Upload a GIF file', exact: true }).click();
  const chooser = await filePromise;
  await chooser.setFiles({
    name: 'synthetic-two-frames.gif',
    mimeType: 'image/gif',
    buffer: syntheticGif,
  });
  // Completion/processing is not a second upload: the only polling operation is the user's
  // explicit read-only readiness check. Never replay a ticket, complete, provider import or post.
  const playPreview = main.getByRole('button', { name: 'Play GIF', exact: true });
  const check = main.getByRole('button', { name: 'Check GIF readiness', exact: true });
  await expect
    .poll(
      async () => {
        if (await playPreview.isVisible()) return true;
        if ((await check.isVisible()) && (await check.isEnabled())) await check.click();
        return false;
      },
      { timeout: 45000, intervals: [500, 1000, 2000] },
    )
    .toBe(true);
  await expect(field).toHaveValue('');
  const send = main.getByRole('button', { name: 'Comment', exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  const rows = main
    .getByRole('article')
    .filter({ has: page.getByRole('button', { name: 'Play GIF', exact: true }) });
  await expect(rows).toHaveCount(1);
  const current = await apiAs<CommentView[]>(
    token,
    'GET',
    `/api/v1/posts/${post.id}/comments?sort=OLDEST`,
  );
  expect(current).toHaveLength(1);
  const comment = current[0];
  expect(comment).toMatchObject({
    postId: post.id,
    authorId: ownerId,
    isOwn: true,
    body: '',
    state: 'PUBLISHED',
    pendingReview: false,
    gif: { kind: 'GIF', status: 'READY' },
  });
  expect(comment?.gifUnavailable).not.toBe(true);
  expect(comment?.gif?.id).toMatch(/^[0-9a-f-]{36}$/i);
  const original = comment?.gif?.renditions?.find((r) => r.variant === 'ORIGINAL');
  const thumb = comment?.gif?.renditions?.find((r) => r.variant === 'THUMB');
  expect(original?.contentType).toBe('image/gif');
  expect(['image/png', 'image/jpeg']).toContain(thumb?.contentType);
  if (!original || !thumb) throw Error('Expected actual sanitized original and static thumbnail');
  expect(new URL(original.url).pathname).not.toBe(new URL(thumb.url).pathname);
  // An independent current document must still display the actual viewer-authorized GIF,
  // without an animated source until the viewer explicitly asks it to play.
  await page.reload();
  const row = main
    .getByRole('article')
    .filter({ has: page.getByRole('button', { name: 'Play GIF', exact: true }) });
  await expect(row).toHaveCount(1);
  const image = row.getByRole('img', { name: 'Animated GIF', exact: true });
  await expect(image).toBeVisible();
  await expect
    .poll(
      async () => new URL((await image.getAttribute('src')) ?? 'https://fixture.invalid').pathname,
    )
    .toBe(new URL(thumb.url).pathname);
  await row.getByRole('button', { name: 'Play GIF', exact: true }).click();
  await expect
    .poll(
      async () => new URL((await image.getAttribute('src')) ?? 'https://fixture.invalid').pathname,
    )
    .toBe(new URL(original.url).pathname);
  await expect
    .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Pause GIF', exact: true }).click();
  await expect
    .poll(
      async () => new URL((await image.getAttribute('src')) ?? 'https://fixture.invalid').pathname,
    )
    .toBe(new URL(thumb.url).pathname);
});
