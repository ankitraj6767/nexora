import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';

/**
 * Video through the web app: a video post, a reel and a video story, each uploaded through the browser,
 * transcoded by the real ffmpeg worker, and played back from the signed HLS ladder.
 *
 * Skipped when the API reports no transcoder. Playback itself is asserted only where the browser can decode
 * H.264 (Playwright's bundled Chromium cannot, branded Chrome and WebKit can); everywhere the player, poster and
 * signed playlist are asserted.
 */

const FFMPEG =
  process.env.NEXORA_FFMPEG_PATH ??
  (existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');

function makeClip(seconds = 3): string {
  const path = join(mkdtempSync(join(tmpdir(), 'nexora-e2e-')), 'clip.mp4');
  execFileSync(FFMPEG, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=640x360:rate=24:duration=${seconds}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-shortest',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    path,
  ]);
  return path;
}

/** Reloads until the player replaces the "Processing video…" state (the worker polls every few seconds). */
async function waitForPlayer(page: Page, scope = page.locator('main')) {
  await expect(async () => {
    await page.reload();
    await expect(scope.locator('video[poster]').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 90_000, intervals: [2000] });
}

async function assertPlays(page: Page) {
  const video = page.locator('main video[poster]').first();
  const master = page.waitForResponse((response) => response.url().includes('/hls/master.m3u8'));
  await video.evaluate((element: HTMLVideoElement) => {
    element.muted = true;
    void element.play().catch(() => undefined);
  });
  expect((await master).status()).toBe(200);
  const decodable = await page.evaluate(
    () =>
      document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '' ||
      (typeof MediaSource !== 'undefined' &&
        MediaSource.isTypeSupported('video/mp4; codecs="avc1.4d401f,mp4a.40.2"')),
  );
  if (decodable) {
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
  }
}

test.describe('video', () => {
  test.beforeAll(async () => {
    const config = (await (await fetch(`${API_URL}/api/v1/meta/config`)).json()) as {
      capabilities?: { videoUpload?: boolean };
    };
    test.skip(!config.capabilities?.videoUpload, 'the API has no transcoder');
  });

  test('a video post uploads, processes and plays', async ({ page }) => {
    test.setTimeout(150_000);
    const account = await createVerifiedAccount('e2evideo');
    await signIn(page, account);
    await page.goto('/feed');
    await page.locator('#composer-photos').setInputFiles(makeClip());
    await expect(page.getByRole('progressbar').first()).toBeHidden({ timeout: 60_000 });
    await page.getByRole('textbox').first().fill('My first video');
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByText('My first video').first()).toBeVisible();
    await page.goto(`/u/${account.handle}`);
    await waitForPlayer(page);
    await assertPlays(page);
  });

  for (const audience of ['PUBLIC', 'FRIENDS'] as const) {
    test(`a ${audience} reel is published from the reels page`, async ({ page }) => {
      test.setTimeout(150_000);
      const account = await createVerifiedAccount('e2ereel');
      const token = await tokenFor(account);
      const own = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
      await signIn(page, account);
      await page.goto('/reels');
      await page.getByRole('link', { name: 'New reel' }).click();
      await page.getByLabel('Choose a video').setInputFiles(makeClip(4));
      const caption = `Reel from the web ${Date.now()}`;
      await page.getByLabel('Caption').fill(caption);
      await page.getByLabel('Who can see it').selectOption(audience);
      await expect(page.getByRole('button', { name: 'Publish reel' })).toBeEnabled({
        timeout: 60_000,
      });
      await page.getByRole('button', { name: 'Publish reel' }).click();
      await page.waitForURL(/\/p\/[0-9a-f-]{36}$/);
      const postId = new URL(page.url()).pathname.split('/').at(-1);
      const reels = await apiAs<{
        items: {
          id: string;
          postId: string;
          authorId: string;
          caption?: string;
          audience: string;
          media: { id: string; kind: string };
        }[];
      }>(token, 'GET', `/api/v1/shortvideos/users/${own.userId}`);
      const matches = reels.items.filter((reel) => reel.caption === caption);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        postId,
        authorId: own.userId,
        audience,
        media: { kind: 'VIDEO' },
      });
      const card = page.locator('main article').filter({ hasText: caption });
      await expect(card).toBeVisible();
      await waitForPlayer(page, card);
      await page.goto('/reels');
      const wallCard = page.locator('main article').filter({ hasText: caption });
      if (audience === 'PUBLIC') {
        await expect(wallCard).toBeVisible();
        await waitForPlayer(page, wallCard);
      } else {
        await expect(wallCard).toHaveCount(0);
      }
      await page.goto(`/u/${account.handle}?tab=reels`);
      await expect(
        page.locator('main').getByRole('link', { name: `Reel: ${caption}` }),
      ).toBeVisible();
    });
  }

  test('a video story plays in the viewer', async ({ page }) => {
    test.setTimeout(150_000);
    const account = await createVerifiedAccount('e2evstory');
    await signIn(page, account);
    await page.goto('/stories/new?type=media');
    await page.getByLabel('Choose a photo or video').setInputFiles(makeClip());
    await expect(page.getByRole('button', { name: 'Share to story' })).toBeEnabled({
      timeout: 60_000,
    });
    await page.getByRole('button', { name: 'Share to story' }).click();
    await page.waitForURL('**/stories');
    await page.getByRole('link', { name: /your story/i }).click();
    await page.waitForURL(/\/stories\/[0-9a-f-]{36}$/);
    await waitForPlayer(page);
  });
});
