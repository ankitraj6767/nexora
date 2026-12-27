import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Story = { id: string; authorId: string };
type Highlight = {
  id: string;
  ownerId: string;
  title: string;
  audience: string;
  storyCount: number;
  cover?: { storyId: string };
};
test('existing highlight selection skips confirmed member and lost committed add locks selected draft, independent native review without replay', async ({
  page,
  context,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic highlight membership',
  );
  const account = await createVerifiedAccount('e2ehighlightadd');
  const token = await tokenFor(account),
    owner = await userIdFor(token);
  const labels = [
    'Already included fixture ' + account.handle,
    'Selected second fixture ' + account.handle,
    'Selected third fixture ' + account.handle,
  ];
  const stories: Story[] = [];
  for (const textBody of labels) {
    const story = await apiAs<Story>(token, 'POST', '/api/v1/stories', {
      kind: 'TEXT',
      textBody,
      audience: 'FRIENDS',
    });
    expect(story.authorId).toBe(owner);
    stories.push(story);
  }
  const [first, second, third] = stories;
  if (!first || !second || !third) throw Error('Missing synthetic stories');
  const title = 'Existing synthetic highlight';
  const selected = await apiAs<Highlight>(token, 'POST', '/api/v1/stories/highlights', {
    title,
    audience: 'FRIENDS',
    storyIds: [first.id],
  });
  expect(selected).toMatchObject({
    ownerId: owner,
    title,
    audience: 'FRIENDS',
    storyCount: 1,
    cover: { storyId: first.id },
  });
  const read = () =>
    apiAs<{ highlight: Highlight; stories: Story[] }>(
      token,
      'GET',
      '/api/v1/stories/highlights/' + selected.id,
    );
  const list = () =>
    apiAs<Highlight[]>(token, 'GET', '/api/v1/stories/users/' + owner + '/highlights');
  expect((await read()).stories.map((row) => row.id)).toEqual([first.id]);
  await signIn(page, account);
  await page.goto('/stories/archive');
  const main = page.locator('main#main');
  for (const label of labels) {
    const tile = main.getByRole('button', { name: /Story from/ }).filter({ hasText: label });
    await expect(tile).toBeEnabled();
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
  }
  await main.getByRole('button', { name: 'Add to highlight', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to highlight', exact: true });
  const target = dialog.getByRole('button').filter({ hasText: title });
  await expect(target).toHaveCount(1);
  await expect(target).toBeEnabled();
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
  await target.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'We couldn’t confirm every selected story in this highlight. Review your archive before trying again.',
  );
  await expect(dialog.getByText('3 stories selected', { exact: true })).toBeVisible();
  await expect(target).toBeDisabled();
  await expect(
    dialog.getByRole('button', { name: 'Create highlight', exact: true }),
  ).toBeDisabled();
  expect(writes).toBe(1);
  const current = await read();
  expect(current.highlight).toMatchObject({
    id: selected.id,
    ownerId: owner,
    title,
    audience: 'FRIENDS',
    storyCount: 3,
    cover: { storyId: first.id },
  });
  expect(current.stories.map((row) => row.id)).toEqual([first.id, second.id, third.id]);
  expect(await list()).toHaveLength(1);
  const newPage = context.waitForEvent('page');
  await dialog
    .getByRole('link', { name: 'Review highlights (opens in a new tab)', exact: true })
    .click();
  const review = await newPage;
  await review.waitForURL('**/stories/archive');
  const highlights = review.locator('main#main section[aria-labelledby=archive-highlights]');
  await expect(
    highlights.getByRole('textbox', { name: 'Highlight name', exact: true }),
  ).toHaveValue(title);
  await expect(highlights.getByText('3 stories', { exact: true })).toBeVisible();
  expect((await read()).stories.map((row) => row.id)).toEqual([first.id, second.id, third.id]);
  expect(await list()).toHaveLength(1);
  expect(writes).toBe(1);
  await expect(target).toBeDisabled();
  await expect(dialog.getByText('3 stories selected', { exact: true })).toBeVisible();
});
