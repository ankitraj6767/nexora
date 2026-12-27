import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
type Story = { id: string; authorId: string; textBody: string };
type Highlight = {
  id: string;
  ownerId: string;
  title: string;
  audience: string;
  storyCount: number;
  cover?: { storyId: string };
};
test('selected own highlight cover removal committed before lost response, no replay or guessed count, independent current cover and archive intact', async ({
  page,
  context,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic story highlight membership',
  );
  const account = await createVerifiedAccount('e2ehighlightremove');
  const token = await tokenFor(account),
    owner = await userIdFor(token);
  const firstText = 'Selected cover fixture ' + account.handle,
    secondText = 'Retained story fixture ' + account.handle;
  const make = (textBody: string) =>
    apiAs<Story>(token, 'POST', '/api/v1/stories', { kind: 'TEXT', textBody, audience: 'FRIENDS' });
  const first = await make(firstText),
    second = await make(secondText);
  expect(first.authorId).toBe(owner);
  expect(second.authorId).toBe(owner);
  const title = 'Synthetic removal highlight';
  const highlight = await apiAs<Highlight>(token, 'POST', '/api/v1/stories/highlights', {
    title,
    audience: 'FRIENDS',
    storyIds: [first.id, second.id],
  });
  expect(highlight).toMatchObject({
    ownerId: owner,
    title,
    storyCount: 2,
    cover: { storyId: first.id },
  });
  const detail = () =>
    apiAs<{ highlight: Highlight; stories: Story[] }>(
      token,
      'GET',
      '/api/v1/stories/highlights/' + highlight.id,
    );
  const archive = () => apiAs<{ items: Story[] }>(token, 'GET', '/api/v1/stories/archive?limit=30');
  expect((await detail()).stories.map((row) => row.id)).toEqual([first.id, second.id]);
  await signIn(page, account);
  await page.goto('/stories/archive');
  const highlights = page.locator('main#main section[aria-labelledby=archive-highlights]');
  await expect(
    highlights.getByRole('textbox', { name: 'Highlight name', exact: true }),
  ).toHaveValue(title);
  await highlights.getByRole('button', { name: 'Edit stories', exact: true }).click();
  const selected = highlights.locator('li[aria-label]').filter({ hasText: firstText });
  await expect(selected).toHaveCount(1);
  await expect(selected.getByText(firstText, { exact: true })).toBeVisible();
  await expect(selected).toHaveAttribute('aria-label', new RegExp(firstText));
  await expect(selected.getByRole('button', { name: 'Cover', exact: true })).toBeDisabled();
  const remove = selected.getByRole('button', { name: 'Remove', exact: true });
  await expect(remove).toBeEnabled();
  let writes = 0;
  await page.route('**/stories/archive', async (route) => {
    if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) {
      await route.continue();
      return;
    }
    writes++;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  await remove.click();
  await expect(highlights.getByRole('alert')).toContainText(
    'We couldn’t confirm that the selected story was removed from this highlight. Review your archive before trying again.',
  );
  await expect(remove).toBeDisabled();
  // The prior known row/count remain unchanged in this uncertain document, not an optimistic decrement.
  await expect(highlights.getByText('2 stories', { exact: true })).toBeVisible();
  expect(writes).toBe(1);
  const current = await detail();
  expect(current.highlight).toMatchObject({
    id: highlight.id,
    ownerId: owner,
    title,
    audience: 'FRIENDS',
    storyCount: 1,
    cover: { storyId: second.id },
  });
  expect(current.stories.map((row) => row.id)).toEqual([second.id]);
  expect((await archive()).items.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
  const next = context.waitForEvent('page');
  await highlights
    .getByRole('link', { name: 'Review highlights (opens in a new tab)', exact: true })
    .click();
  const review = await next;
  await review.waitForURL('**/stories/archive');
  const newHighlights = review.locator('main#main section[aria-labelledby=archive-highlights]');
  await expect(newHighlights.getByText('1 story', { exact: true })).toBeVisible();
  await newHighlights.getByRole('button', { name: 'Edit stories', exact: true }).click();
  const retained = newHighlights.locator('li[aria-label]').filter({ hasText: secondText });
  await expect(retained).toHaveCount(1);
  await expect(retained.getByRole('button', { name: 'Cover', exact: true })).toBeDisabled();
  await expect(newHighlights.getByText(firstText, { exact: true })).toHaveCount(0);
  const ownArchive = review.locator('main#main section[aria-labelledby=archive-stories]');
  await expect(ownArchive.getByText(firstText, { exact: true })).toBeVisible();
  await expect(ownArchive.getByText(secondText, { exact: true })).toBeVisible();
  expect((await detail()).stories.map((row) => row.id)).toEqual([second.id]);
  expect(writes).toBe(1);
  await expect(remove).toBeDisabled();
});
