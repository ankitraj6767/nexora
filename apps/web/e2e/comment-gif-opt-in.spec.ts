import { closeSync, constants, lstatSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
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

// Wrapper-only fixed diagnostic. No assertion values, URLs, account ids or response data are written.
type PositiveStage =
  | 'CONFIG'
  | 'ACCOUNT'
  | 'POST'
  | 'SIGN_IN'
  | 'POST_DOCUMENT'
  | 'COMPOSER'
  | 'OPEN_PICKER'
  | 'FILE_CHOOSER'
  | 'SELECT_FILE'
  | 'READY_READ'
  | 'SUBMIT'
  | 'CONFIRMED_ROW'
  | 'NATIVE_READ'
  | 'NATIVE_RECEIPT'
  | 'NATIVE_RENDITIONS'
  | 'RELOAD'
  | 'STATIC_PREVIEW'
  | 'PLAY'
  | 'ORIGINAL_SRC'
  | 'ORIGINAL_DECODE'
  | 'PAUSE'
  | 'PAUSED_SRC'
  | 'COMPLETE';

function markStage(stage: PositiveStage) {
  const scratch = process.env.NEXORA_GIF_POSITIVE_SCRATCH;
  const runnerTemp = process.env.RUNNER_TEMP;
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.CI !== 'true' ||
    process.env.GITHUB_JOB !== 'browser-projects' ||
    process.env.NEXORA_GIF_COMMENTS_E2E !== '1' ||
    !scratch ||
    !runnerTemp ||
    !isAbsolute(scratch) ||
    !isAbsolute(runnerTemp)
  )
    return;
  try {
    const directory = lstatSync(scratch);
    const canonical = realpathSync(scratch);
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (directory.mode & 0o777) !== 0o700 ||
      dirname(canonical) !== realpathSync(runnerTemp) ||
      !/^nexora-gif-positive\.[A-Za-z0-9]{8}$/.test(basename(canonical))
    )
      return;
    const marker = join(canonical, 'gif-positive-stage');
    // A private, newly created wrapper directory is the only supported destination.
    // Reject an existing symlink/non-regular/hardlinked marker, and use O_NOFOLLOW.
    try {
      const previous = lstatSync(marker);
      if (
        !previous.isFile() ||
        previous.isSymbolicLink() ||
        previous.nlink !== 1 ||
        (previous.mode & 0o777) !== 0o600
      )
        return;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') return;
    }
    const fd = openSync(
      marker,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeFileSync(fd, stage + '\n', 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    // Diagnostic failure must not change the existing synthetic assertion outcome.
  }
}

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
  markStage('CONFIG');
  const config = await apiAs<MetaConfig>(null, 'GET', '/api/v1/meta/config');
  expect(config.capabilities?.gifComments).toBe(true);
  markStage('ACCOUNT');
  const writer = await createVerifiedAccount('e2egifcomment');
  const token = await tokenFor(writer);
  const ownerId = await userIdFor(token);
  markStage('POST');
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body: 'Synthetic GIF-only comment post',
    audience: 'PUBLIC',
  });
  markStage('SIGN_IN');
  await signIn(page, writer);
  markStage('POST_DOCUMENT');
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main#main');
  markStage('COMPOSER');
  const field = main.getByRole('textbox', { name: 'Write a comment', exact: true });
  await expect(field).toBeVisible();
  await expect(field).toHaveValue('');
  markStage('OPEN_PICKER');
  await main.getByRole('button', { name: 'Add GIF', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a GIF', exact: true });
  await expect(dialog).toBeVisible();
  markStage('FILE_CHOOSER');
  const filePromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Upload a GIF file', exact: true }).click();
  const chooser = await filePromise;
  markStage('SELECT_FILE');
  await chooser.setFiles({
    name: 'synthetic-two-frames.gif',
    mimeType: 'image/gif',
    buffer: syntheticGif,
  });
  // Completion/processing is not a second upload: the only polling operation is the user's
  // explicit read-only readiness check. Never replay a ticket, complete, provider import or post.
  markStage('READY_READ');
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
  markStage('SUBMIT');
  const send = main.getByRole('button', { name: 'Comment', exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  markStage('NATIVE_READ');
  let current: CommentView[] = [];
  await expect
    .poll(async () => {
      current = await apiAs<CommentView[]>(
        token,
        'GET',
        `/api/v1/posts/${post.id}/comments?sort=OLDEST`,
      );
      return current.length;
    })
    .toBe(1);
  markStage('NATIVE_RECEIPT');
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
  markStage('NATIVE_RENDITIONS');
  const original = comment?.gif?.renditions?.find((r) => r.variant === 'ORIGINAL');
  const thumb = comment?.gif?.renditions?.find((r) => r.variant === 'THUMB');
  expect(original?.contentType).toBe('image/gif');
  expect(['image/png', 'image/jpeg']).toContain(thumb?.contentType);
  if (!original || !thumb) throw Error('Expected actual sanitized original and static thumbnail');
  expect(new URL(original.url).pathname).not.toBe(new URL(thumb.url).pathname);
  markStage('CONFIRMED_ROW');
  const rows = main
    .getByRole('article')
    .filter({ has: page.getByRole('button', { name: 'Play GIF', exact: true }) });
  await expect(rows).toHaveCount(1);
  // An independent current document must still display the actual viewer-authorized GIF,
  // without an animated source until the viewer explicitly asks it to play.
  markStage('RELOAD');
  await page.reload();
  markStage('STATIC_PREVIEW');
  // The action label changes between Play and Pause. Anchor the same unique native row
  // to its immutable rendered author and GIF image, not to the changing action label.
  const row = main
    .getByRole('article')
    .filter({ has: page.getByRole('img', { name: 'Animated GIF', exact: true }) })
    .filter({ has: page.getByText(`@${writer.handle}`, { exact: true }) });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('button', { name: 'Play GIF', exact: true })).toHaveCount(1);
  const image = row.getByRole('img', { name: 'Animated GIF', exact: true });
  await expect(image).toBeVisible();
  await expect
    .poll(
      async () => new URL((await image.getAttribute('src')) ?? 'https://fixture.invalid').pathname,
    )
    .toBe(new URL(thumb.url).pathname);
  markStage('PLAY');
  await row.getByRole('button', { name: 'Play GIF', exact: true }).click();
  markStage('ORIGINAL_SRC');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('button', { name: 'Pause GIF', exact: true })).toHaveCount(1);
  await expect
    .poll(
      async () => new URL((await image.getAttribute('src')) ?? 'https://fixture.invalid').pathname,
    )
    .toBe(new URL(original.url).pathname);
  markStage('ORIGINAL_DECODE');
  await expect
    .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  markStage('PAUSE');
  await row.getByRole('button', { name: 'Pause GIF', exact: true }).click();
  markStage('PAUSED_SRC');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('button', { name: 'Play GIF', exact: true })).toHaveCount(1);
  await expect
    .poll(
      async () => new URL((await image.getAttribute('src')) ?? 'https://fixture.invalid').pathname,
    )
    .toBe(new URL(thumb.url).pathname);
  markStage('COMPLETE');
});
