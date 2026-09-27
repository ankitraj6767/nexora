import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { gradientPng } from './helpers/png';

/**
 * Photos in posts, end to end: the browser PUTs straight to object storage, the worker renders the ladder,
 * and the feed shows the image with its description.
 *
 * The one assertion a shape check cannot make is that the rendered `<img>` actually loads — a signed URL
 * that 403s passes every JSON assertion and reaches the user as a broken picture.
 */
test.describe('photos', () => {
  test('a photo with a description is uploaded, posted and rendered', async ({ page }) => {
    test.setTimeout(120_000);
    const account = await createVerifiedAccount('e2ephoto');
    await signIn(page, account);

    await page.locator('#composer-photos').setInputFiles({
      name: 'gradient.png',
      mimeType: 'image/png',
      buffer: gradientPng(900, 600),
    });

    // Uploads go browser → storage directly; the button waits for them.
    await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await page
      .getByLabel('Description of photo 1', { exact: true })
      .fill('A red to green gradient');
    await page.getByPlaceholder("What's happening?").fill(`Gradient ${Date.now()}`);
    await page.getByRole('button', { name: 'Post', exact: true }).click();
    // Wait for the action to finish before reloading — a reload mid-action discards its result.
    await expect(page.getByRole('list', { name: 'Attached photos' })).toHaveCount(0, {
      timeout: 15_000,
    });

    // The post appears with its photo; processing may still be under way on the first render.
    const photo = page.getByRole('img', { name: 'A red to green gradient' });
    await expect(async () => {
      await page.reload();
      await expect(photo.first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 60_000 });

    // And the image genuinely loaded from its signed URL.
    const loaded = await photo
      .first()
      .evaluate(
        (element) =>
          (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0,
      );
    expect(loaded, 'the signed rendition URL must serve a decodable image').toBe(true);
  });

  test('a photo-only post needs no caption, and an unsupported file is refused before upload', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const account = await createVerifiedAccount('e2ephoto2');
    await signIn(page, account);

    await page.locator('#composer-photos').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a photo'),
    });
    // Worded for what this server accepts: photos only, or photos and video once a transcoder runs.
    await expect(
      page.getByText(
        /only JPEG and PNG photos|add a JPEG or PNG photo, or an MP4, MOV or WebM video/i,
      ),
    ).toBeVisible();
    await expect(page.getByRole('list', { name: 'Attached photos' })).toHaveCount(0);

    await page.locator('#composer-photos').setInputFiles({
      name: 'small.png',
      mimeType: 'image/png',
      buffer: gradientPng(320, 240),
    });
    const post = page.getByRole('button', { name: 'Post', exact: true });
    await expect(post).toBeEnabled({ timeout: 30_000 });
    await post.click();
    await expect(page.getByRole('list', { name: 'Attached photos' })).toHaveCount(0, {
      timeout: 15_000,
    });
  });

  test('a profile photo and cover can be set and removed', async ({ page }) => {
    test.setTimeout(120_000);
    const account = await createVerifiedAccount('e2eavatar');
    await signIn(page, account);

    await page.goto('/settings/profile');
    await page.getByLabel('Choose a profile photo').setInputFiles({
      name: 'me.png',
      mimeType: 'image/png',
      buffer: gradientPng(400, 400),
    });
    await expect(page.getByText(/your profile photo was updated/i)).toBeVisible({
      timeout: 30_000,
    });

    await page.getByLabel('Choose a cover image').setInputFiles({
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: gradientPng(1200, 400),
    });
    await expect(page.getByText(/your cover image was updated/i)).toBeVisible({ timeout: 30_000 });

    // Once processed, the profile shows a real image rather than the initial.
    await expect(async () => {
      await page.goto(`/u/${account.handle}`);
      const avatar = page.locator('header img[aria-hidden="true"]').first();
      await expect(avatar).toBeVisible({ timeout: 2_000 });
      expect(
        await avatar.evaluate((element) => (element as HTMLImageElement).naturalWidth),
      ).toBeGreaterThan(0);
    }).toPass({ timeout: 60_000 });

    await page.goto('/settings/profile');
    await page.getByRole('button', { name: 'Remove' }).first().click();
    await expect(page.getByText(/your profile photo was removed/i)).toBeVisible();
  });

  test('removing a photo before posting takes it out of the post', async ({ page }) => {
    const account = await createVerifiedAccount('e2ephoto3');
    await signIn(page, account);

    await page.locator('#composer-photos').setInputFiles([
      { name: 'a.png', mimeType: 'image/png', buffer: gradientPng(200, 200) },
      { name: 'b.png', mimeType: 'image/png', buffer: gradientPng(220, 200) },
    ]);
    await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Remove photo 1' }).click();
    await expect(
      page.getByRole('list', { name: 'Attached photos' }).getByRole('listitem'),
    ).toHaveCount(1);
  });
});
