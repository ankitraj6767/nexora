import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor, userIdFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import type { MessageView, MetaConfig } from '@/lib/types';
const loopback = (hostname: string) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
test('video message controls follow exact native capability; enabled fixture sends actual HLS video and preserves text', async ({
  page,
  browser,
  request,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) || !loopback(new URL(API_URL).hostname),
    'Disposable synthetic video storage only',
  );
  test.slow();
  const config = await apiAs<MetaConfig>(null, 'GET', '/api/v1/meta/config'),
    enabled = config.capabilities?.videoUpload === true;
  const sender = await createVerifiedAccount('msgvideoalice'),
    recipient = await createVerifiedAccount('msgvideobob');
  await befriend(sender, recipient);
  const senderToken = await tokenFor(sender),
    recipientToken = await tokenFor(recipient),
    senderId = await userIdFor(senderToken),
    recipientId = await userIdFor(recipientToken);
  const conversation = await apiAs<{ id: string }>(
      senderToken,
      'POST',
      '/api/v1/conversations/direct',
      { userId: recipientId },
    ),
    path = `/messages/${conversation.id}`,
    route = `/api/v1/conversations/${conversation.id}/messages?limit=50`;
  await signIn(page, sender);
  await page.goto(path);
  const main = page.locator('main#main'),
    text = main.getByLabel('Write a message', { exact: true });
  await expect(text).toBeVisible();
  const chooser = main.getByLabel('Add video', { exact: true });
  if (!enabled) {
    await expect(chooser).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Add video', exact: true })).toHaveCount(0);
    return;
  }
  // Positive branch only when the real local API advertised a transcoder; fixture is a new silent test pattern.
  test.setTimeout(150000);
  const directory = mkdtempSync(join(tmpdir(), 'nexora-msg-video-')),
    clip = join(directory, 'clip.mp4');
  try {
    const ffmpeg =
      process.env.NEXORA_FFMPEG_PATH ??
      (existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
    execFileSync(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=24:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        clip,
      ],
      { timeout: 20000 },
    );
    const retained = 'Separate unsent video draft';
    await text.fill(retained);
    await expect(chooser).toBeEnabled();
    await chooser.setInputFiles(clip);
    const textSend = main.getByRole('button', { name: 'Send', exact: true });
    await expect(textSend).toBeDisabled();
    await main.getByRole('button', { name: 'Upload video', exact: true }).click();
    const send = main.getByRole('button', { name: 'Send video', exact: true }),
      check = main.getByRole('button', { name: 'Check video status', exact: true });
    await expect
      .poll(
        async () => {
          if ((await send.isVisible()) && (await send.isEnabled())) return true;
          if ((await check.isVisible()) && (await check.isEnabled())) await check.click();
          return false;
        },
        { timeout: 90000, intervals: [1000, 1500, 2000] },
      )
      .toBe(true);
    await expect(main.getByText('Video is ready to send.', { exact: true })).toBeVisible();
    await send.click();
    await expect(
      main.getByText('Video sent. Review the current conversation to see it.', { exact: true }),
    ).toBeVisible();
    await expect(text).toHaveValue(retained);
    await expect(textSend).toBeEnabled();
    const sent = (await apiAs<MessageView[]>(senderToken, 'GET', route)).filter(
      (m) => m.kind === 'VIDEO',
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      conversationId: conversation.id,
      senderId,
      kind: 'VIDEO',
      media: [{ kind: 'VIDEO', status: 'READY', contentType: 'video/mp4' }],
    });
    expect(sent[0]?.body ?? '').toBe('');
    expect(sent[0]?.clientId).toBeTruthy();
    const media = sent[0]?.media[0],
      master = media?.renditions?.find((row) => row.variant === 'HLS');
    if (!media || !master) throw Error('Expected native HLS receipt');
    const url = new URL(master.url);
    expect(loopback(url.hostname)).toBe(true);
    expect(url.pathname).toBe(`/api/v1/media/${media.id}/hls/master.m3u8`);
    const playlist = await request.get(url.toString(), { maxRedirects: 0 });
    expect(playlist.status()).toBe(200);
    expect(await playlist.text()).toContain('#EXTM3U');
    const recipientContext = await browser.newContext();
    try {
      const recipientPage = await recipientContext.newPage();
      await signIn(recipientPage, recipient);
      await recipientPage.goto(path);
      const player = recipientPage.locator('main#main video[poster]');
      await expect(player).toHaveCount(1);
      await expect(player).toBeVisible();
      const readback = (await apiAs<MessageView[]>(recipientToken, 'GET', route)).find(
        (m) => m.id === sent[0]?.id,
      );
      expect(readback?.media[0]?.id).toBe(media.id);
      await expect(text).toHaveValue(retained);
    } finally {
      await recipientContext.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
