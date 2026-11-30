import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor } from './helpers/graph';
import { apiAs, eventually } from './helpers/api';
import { gradientPng } from './helpers/png';

/**
 * The profile's Media and Tagged tabs: `GET /posts/by/{id}/media` and `GET /posts/tagged/{id}`.
 *
 * The photo is uploaded over the API — ticket, presigned PUT, complete — the same three steps the browser takes,
 * so this spec is about the tabs rather than the composer (media.spec.ts covers that).
 */
async function uploadPng(token: string): Promise<string> {
  const bytes = gradientPng(320, 240);
  const ticket = await apiAs<{
    assetId: string;
    url: string;
    method: string;
    headers: Record<string, string>;
  }>(token, 'POST', '/api/v1/media/tickets', {
    contentType: 'image/png',
    byteSize: bytes.length,
  });
  const headers = Object.fromEntries(
    Object.entries(ticket.headers).filter(
      ([name]) => !['content-length', 'host'].includes(name.toLowerCase()),
    ),
  );
  const put = await fetch(ticket.url, {
    method: ticket.method || 'PUT',
    headers,
    body: new Uint8Array(bytes),
  });
  if (!put.ok) {
    throw new Error(`Storage refused the upload: ${put.status}`);
  }
  await apiAs(token, 'POST', `/api/v1/media/${ticket.assetId}/complete`);
  return ticket.assetId;
}

test.describe('profile tabs', () => {
  test('Media lists photo posts only, and Tagged lists posts that mention the account', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const owner = await createVerifiedAccount('e2eptown');
    const friend = await createVerifiedAccount('e2eptfr');
    const ownerToken = await tokenFor(owner);
    const friendToken = await tokenFor(friend);

    const textOnly = `Just words ${Date.now()}`;
    const withPhoto = `With a photo ${Date.now()}`;
    await apiAs(ownerToken, 'POST', '/api/v1/posts', { body: textOnly, audience: 'PUBLIC' });
    const assetId = await uploadPng(ownerToken);
    await apiAs(ownerToken, 'POST', '/api/v1/posts', {
      body: withPhoto,
      audience: 'PUBLIC',
      mediaAssetIds: [assetId],
    });
    // Friends, so the owner's mention settings cannot decline the tag whatever their defaults are.
    await befriend(friend, owner);
    const marker = `tagged${Date.now()}`;
    const mention = `Hello @${owner.handle} ${marker}`;
    await apiAs(friendToken, 'POST', '/api/v1/posts', { body: mention, audience: 'PUBLIC' });

    await signIn(page, friend);
    await page.goto(`/u/${owner.handle}`);

    const profile = page.getByRole('main');
    const tabs = profile.getByRole('navigation', { name: 'Profile sections' });
    await expect(tabs.getByRole('link', { name: 'Posts' })).toHaveAttribute('aria-current', 'page');
    await expect(profile.getByText(textOnly, { exact: true })).toBeVisible();

    // Media: the photo post, not the text-only one.
    const ownerId = (await apiAs<{ userId: string }>(ownerToken, 'GET', '/api/v1/users/me')).userId;
    await eventually(async () => {
      const media = await apiAs<{ items: { id: string }[] }>(
        ownerToken,
        'GET',
        `/api/v1/posts/by/${ownerId}/media?limit=5`,
      );
      return media.items.length > 0;
    });
    await tabs.getByRole('link', { name: 'Media' }).click();
    await page.waitForURL(`**/u/${owner.handle}?tab=media`);
    await expect(tabs.getByRole('link', { name: 'Media' })).toHaveAttribute('aria-current', 'page');
    await expect(profile.getByText(withPhoto, { exact: true })).toBeVisible();
    await expect(profile.getByText(textOnly, { exact: true })).toHaveCount(0);

    // Tagged: the friend's post mentioning the owner.
    await tabs.getByRole('link', { name: 'Tagged' }).click();
    await page.waitForURL(`**/u/${owner.handle}?tab=tagged`);
    // The mention itself renders as a link, so the post is found by the words around it.
    await expect(profile.getByText(new RegExp(marker))).toBeVisible();
    await expect(profile.getByText(withPhoto, { exact: true })).toHaveCount(0);
  });

  test('an empty tab says so rather than rendering a blank list', async ({ page }) => {
    const owner = await createVerifiedAccount('e2eptempty');
    await signIn(page, owner);
    await page.goto(`/u/${owner.handle}?tab=media`);
    await expect(page.getByRole('heading', { name: 'No photos or videos' })).toBeVisible();
    await page.goto(`/u/${owner.handle}?tab=tagged`);
    await expect(page.getByRole('heading', { name: 'No tagged posts' })).toBeVisible();
  });
});
