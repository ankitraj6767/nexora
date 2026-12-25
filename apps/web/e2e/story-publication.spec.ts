import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import { gradientPng } from './helpers/png';

type StoryReceipt = {
  id: string;
  authorId: string;
  kind: string;
  textBody?: string;
  background?: string;
  audience: string;
  media?: { id: string; kind: string; altText?: string };
  stickers?: { id: string; kind: string; payload: object }[];
};

test('a real text story is confirmed with its poll and own audience, then opens from Stories', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2estorytext');
  const token = await tokenFor(account);
  const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
  await signIn(page, account);
  await page.goto('/stories/new');
  const main = page.locator('main');
  const text = `Story text ${Date.now()}`;
  await main.getByRole('textbox', { name: 'Text', exact: true }).fill(text);
  await main.getByLabel('Who can see it').selectOption('FRIENDS');
  await main.getByRole('button', { name: 'Add a poll' }).click();
  await main.getByLabel('Question', { exact: true }).fill('Which answer?');
  await main.getByLabel('Answer 1', { exact: true }).fill('First');
  await main.getByLabel('Answer 2', { exact: true }).fill('Second');
  await main.getByRole('button', { name: 'Share to story' }).click();
  await page.waitForURL('**/stories');
  const stories = await apiAs<StoryReceipt[]>(token, 'GET', `/api/v1/stories/users/${me.userId}`);
  expect(stories).toHaveLength(1);
  expect(stories[0]).toMatchObject({
    authorId: me.userId,
    kind: 'TEXT',
    textBody: text,
    background: '#6360E8',
    audience: 'FRIENDS',
    stickers: [
      { kind: 'POLL', payload: { question: 'Which answer?', options: ['First', 'Second'] } },
    ],
  });
  expect(stories[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
  const ownLink = main.getByRole('link', { name: /your story/i });
  await expect(ownLink).toHaveAttribute('href', `/stories/${me.userId}`);
  await ownLink.click();
  await page.waitForURL(`**/stories/${me.userId}`);
  await expect(main.getByText(text, { exact: true })).toBeVisible();
  await expect(main.getByRole('group', { name: 'Poll: Which answer?' })).toBeVisible();
});

test('a photo story with its real committed response lost retains and locks the draft for review', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const account = await createVerifiedAccount('e2estoryphoto');
  const token = await tokenFor(account);
  const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
  await signIn(page, account);
  await page.goto('/stories/new?type=media');
  const main = page.locator('main');
  await main.getByLabel(/choose a photo/i).setInputFiles({
    name: 'gradient.png',
    mimeType: 'image/png',
    buffer: gradientPng(900, 600),
  });
  const caption = `Story photo ${Date.now()}`;
  const description = 'An orange and blue gradient';
  await main.getByLabel('Caption (optional)', { exact: true }).fill(caption);
  await main.getByLabel('Description of photo 1', { exact: true }).fill(description);
  const share = main.getByRole('button', { name: 'Share to story' });
  await expect(share).toBeEnabled({ timeout: 60_000 });
  let writes = 0;
  await page.route('**/stories/new?type=media', async (route) => {
    if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) {
      await route.continue();
      return;
    }
    // Send the real action once to the real synthetic API, then simulate losing only its response.
    // This is not a mocked success: the separate author GET below proves the exact durable story.
    writes += 1;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  await share.click();
  await expect(main.getByRole('alert')).toContainText(
    'We couldn’t confirm that your story was shared.',
  );
  await expect(share).toBeDisabled();
  await expect(main.getByLabel('Caption (optional)', { exact: true })).toHaveValue(caption);
  await expect(main.getByRole('button', { name: 'Remove photo 1' })).toBeDisabled();
  expect(writes).toBe(1);
  const stories = await apiAs<StoryReceipt[]>(token, 'GET', `/api/v1/stories/users/${me.userId}`);
  expect(stories).toHaveLength(1);
  expect(stories[0]).toMatchObject({
    authorId: me.userId,
    kind: 'PHOTO',
    textBody: caption,
    audience: 'FOLLOWERS',
    media: { kind: 'IMAGE', altText: description },
  });
  expect(stories[0]?.media?.id).toMatch(/^[0-9a-f-]{36}$/);

  const review = context.waitForEvent('page');
  await main.getByRole('link', { name: 'Check Stories (opens in a new tab)' }).click();
  const reviewPage = await review;
  const reviewMain = reviewPage.locator('main');
  await reviewPage.waitForURL('**/stories');
  await reviewMain.getByRole('link', { name: /your story/i }).click();
  await reviewPage.waitForURL(`**/stories/${me.userId}`);
  await expect(reviewMain.getByText(caption, { exact: true })).toBeVisible();
  const photo = reviewMain.getByRole('img', { name: description, exact: true });
  await expect(async () => {
    await reviewPage.reload();
    await expect(photo).toBeVisible({ timeout: 2_000 });
    expect(
      await photo.evaluate(
        (element: HTMLImageElement) => element.complete && element.naturalWidth > 0,
      ),
    ).toBe(true);
  }).toPass({ timeout: 60_000, intervals: [2_000] });
  expect(writes).toBe(1);
  expect(
    await apiAs<StoryReceipt[]>(token, 'GET', `/api/v1/stories/users/${me.userId}`),
  ).toHaveLength(1);
});
