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

  test('a visible non-own reel can be reported and own history truthfully shows its canonical post', async ({
    page,
    browser,
  }) => {
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic report fixture only',
    );
    test.setTimeout(180_000);
    const author = await createVerifiedAccount('e2ereelreportauthor');
    const reporter = await createVerifiedAccount('e2ereelreportviewer');
    const authorToken = await tokenFor(author);
    const reporterToken = await tokenFor(reporter);
    const own = await apiAs<{ userId: string }>(authorToken, 'GET', '/api/v1/users/me');
    const caption = `Disposable synthetic reel report ${Date.now()}`;
    await signIn(page, author);
    await page.goto('/reels/new');
    await page.getByLabel('Choose a video').setInputFiles(makeClip(4));
    await page.getByLabel('Caption').fill(caption);
    await page.getByLabel('Who can see it').selectOption('PUBLIC');
    const publish = page.getByRole('button', { name: 'Publish reel', exact: true });
    await expect(publish).toBeEnabled({ timeout: 60_000 });
    await publish.click();
    await page.waitForURL(/\/p\/[0-9a-f-]{36}$/);
    const postId = new URL(page.url()).pathname.split('/').at(-1);
    const ownReels = await apiAs<{ items: { id: string; postId: string; caption?: string }[] }>(
      authorToken,
      'GET',
      `/api/v1/shortvideos/users/${own.userId}`,
    );
    const ownReel = ownReels.items.filter((row) => row.caption === caption);
    expect(ownReel).toHaveLength(1);
    expect(ownReel[0]?.postId).toBe(postId);
    expect(ownReel[0]?.id).not.toBe(postId);
    await page.goto('/reels');
    const ownCard = page.locator('main#main article').filter({ hasText: caption });
    await expect(ownCard).toHaveCount(1);
    await expect(ownCard.getByRole('button', { name: 'Report', exact: true })).toHaveCount(0);
    const reporterContext = await browser.newContext();
    try {
      const reporterPage = await reporterContext.newPage();
      await signIn(reporterPage, reporter);
      await reporterPage.goto('/reels');
      const main = reporterPage.locator('main#main');
      const card = main.getByRole('article').filter({ hasText: caption });
      await expect(card).toHaveCount(1);
      const report = card.getByRole('button', { name: 'Report', exact: true });
      await expect(report).toHaveCount(1);
      await report.click();
      const dialog = card.getByRole('dialog');
      await expect(
        dialog.getByRole('heading', { name: 'Report this reel', exact: true }),
      ).toBeVisible();
      await dialog.getByLabel('Reason').selectOption('SPAM');
      await dialog.getByRole('button', { name: 'Send report', exact: true }).click();
      await expect(dialog.getByRole('heading', { name: 'Thanks — we have it' })).toBeVisible();
      const reports = await apiAs<{ targetType: string; reason: string; status: string }[]>(
        reporterToken,
        'GET',
        '/api/v1/reports?limit=50',
      );
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ targetType: 'POST', reason: 'SPAM', status: 'RECEIVED' });
      expect(reports[0]).not.toHaveProperty('targetId');
      expect(reports[0]).not.toHaveProperty('caseId');
      expect(reports[0]).not.toHaveProperty('contentLimited');
      await reporterPage.goto('/settings/reports');
      const row = main.getByRole('listitem');
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('Post');
      await expect(row).toContainText('Spam');
      await expect(row).toContainText('Received');
      await expect(main.getByText(caption, { exact: true })).toHaveCount(0);
    } finally {
      await reporterContext.close();
    }
    expect(await apiAs<unknown[]>(authorToken, 'GET', '/api/v1/reports?limit=50')).toEqual([]);
  });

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
