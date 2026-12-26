import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs, eventually } from './helpers/api';
import { gradientPng } from './helpers/png';
import type { MediaView, PostView } from '@/lib/types';

async function uploadImage(token: string) {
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
  const uploaded = await fetch(ticket.url, {
    method: ticket.method || 'PUT',
    headers,
    body: new Uint8Array(bytes),
  });
  expect(uploaded.ok).toBe(true);
  await apiAs(token, 'POST', `/api/v1/media/${ticket.assetId}/complete`);
  await eventually(
    async () => {
      const image = await apiAs<MediaView>(token, 'GET', `/api/v1/media/${ticket.assetId}`);
      return image.status === 'READY' && image.kind === 'IMAGE' && image;
    },
    { timeoutMs: 90_000, intervalMs: 1500 },
  );
  return ticket.assetId;
}

test('author edits or clears a published photo description, immediately exposed as accessible image name and visible to a fresh authorized reader', async ({
  page,
  browser,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses disposable local API accounts and storage',
  );
  test.setTimeout(180_000);
  const author = await createVerifiedAccount('e2epostalta');
  const reader = await createVerifiedAccount('e2epostaltb');
  const token = await tokenFor(author);
  const readerToken = await tokenFor(reader);
  const assetId = await uploadImage(token);
  const post = await apiAs<PostView>(token, 'POST', '/api/v1/posts', {
    body: 'Synthetic photo accessibility fixture',
    audience: 'PUBLIC',
    mediaAssetIds: [assetId],
  });
  await signIn(page, author);
  await page.goto(`/p/${post.id}`);
  const main = page.getByRole('main');
  await main.getByText('Edit photo descriptions', { exact: true }).click();
  const editor = main.getByRole('textbox', { name: 'Description of photo 1' });
  const description = 'A blue and red synthetic gradient';
  await expect(editor).toBeVisible();
  await editor.fill(description);
  await main.getByRole('button', { name: 'Save description', exact: true }).click();
  await expect(main.getByRole('status').filter({ hasText: 'Description saved' })).toBeVisible();
  await expect(main.getByRole('img', { name: description, exact: true })).toHaveCount(1);
  const persisted = await apiAs<MediaView>(token, 'GET', `/api/v1/media/${assetId}`);
  expect(persisted.altText).toBe(description);
  const projected = await apiAs<PostView>(readerToken, 'GET', `/api/v1/posts/${post.id}`);
  expect(projected.media?.find(({ id }) => id === assetId)?.altText).toBe(description);

  const readerContext = await browser.newContext();
  const readerPage = await readerContext.newPage();
  try {
    await signIn(readerPage, reader);
    await readerPage.goto(`/p/${post.id}`);
    await expect(
      readerPage.getByRole('main').getByRole('img', { name: description, exact: true }),
    ).toBeVisible();
    await expect(readerPage.getByText('Edit photo descriptions', { exact: true })).toHaveCount(0);
  } finally {
    await readerContext.close();
  }

  await editor.fill('');
  await main.getByRole('button', { name: 'Save description', exact: true }).click();
  await expect(main.getByRole('status').filter({ hasText: 'Description saved' })).toBeVisible();
  await expect(main.getByRole('img', { name: description, exact: true })).toHaveCount(0);
  const cleared = await apiAs<MediaView>(token, 'GET', `/api/v1/media/${assetId}`);
  expect(cleared.altText ?? null).toBeNull();
  await page.reload();
  await main.getByText('Edit photo descriptions', { exact: true }).click();
  await expect(editor).toHaveValue('');

  // A committed lost receipt is not a confirmed save: preserve the exact draft, do not replay,
  // and show the real accessible name only after an explicit independent review read.
  const unknownDescription = 'Synthetic accessible description after lost receipt';
  let writes = 0;
  await page.route(`**/p/${post.id}`, async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(assetId)) {
      await route.continue();
      return;
    }
    writes += 1;
    const receipt = await route.fetch({ maxRedirects: 0 });
    expect(receipt.status()).toBe(200);
    await route.abort('failed');
  });
  await editor.fill(unknownDescription);
  const save = main.getByRole('button', { name: 'Save description', exact: true });
  await save.click();
  await expect(
    main.getByText(
      'We couldn’t confirm this description or it has changed elsewhere. Review the post before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(editor).toHaveValue(unknownDescription);
  await expect(save).toBeDisabled();
  await expect(main.getByRole('img', { name: unknownDescription, exact: true })).toHaveCount(0);
  expect((await apiAs<MediaView>(token, 'GET', `/api/v1/media/${assetId}`)).altText).toBe(
    unknownDescription,
  );
  expect(writes).toBe(1);
  await main.getByRole('button', { name: 'Review post', exact: true }).click();
  await expect(main.getByRole('img', { name: unknownDescription, exact: true })).toBeVisible();
  expect(writes).toBe(1);
});
