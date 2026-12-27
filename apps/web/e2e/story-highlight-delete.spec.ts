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
  position: number;
};
test('selected highlight committed delete with lost response leaves neighbor and underlying stories intact, explicit review no replay', async ({
  page,
  context,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic highlight deletion',
  );
  const account = await createVerifiedAccount('e2ehighlightdelete');
  const token = await tokenFor(account),
    owner = await userIdFor(token);
  const targetTitle = 'Selected synthetic highlight',
    neighborTitle = 'Retained synthetic highlight';
  const targetText = 'Selected original story ' + account.handle,
    neighborText = 'Retained original story ' + account.handle;
  const makeStory = (textBody: string) =>
    apiAs<Story>(token, 'POST', '/api/v1/stories', { kind: 'TEXT', textBody, audience: 'FRIENDS' });
  const targetStory = await makeStory(targetText),
    neighborStory = await makeStory(neighborText);
  expect(targetStory.authorId).toBe(owner);
  expect(neighborStory.authorId).toBe(owner);
  const makeHighlight = (title: string, storyId: string) =>
    apiAs<Highlight>(token, 'POST', '/api/v1/stories/highlights', {
      title,
      audience: 'FRIENDS',
      storyIds: [storyId],
    });
  const target = await makeHighlight(targetTitle, targetStory.id),
    neighbor = await makeHighlight(neighborTitle, neighborStory.id);
  expect(target).toMatchObject({ ownerId: owner, title: targetTitle, storyCount: 1, position: 0 });
  expect(neighbor).toMatchObject({
    ownerId: owner,
    title: neighborTitle,
    storyCount: 1,
    position: 1,
  });
  const list = () =>
    apiAs<Highlight[]>(token, 'GET', '/api/v1/stories/users/' + owner + '/highlights');
  const detail = (id: string) =>
    apiAs<{ highlight: Highlight; stories: Story[] }>(
      token,
      'GET',
      '/api/v1/stories/highlights/' + id,
    );
  const archive = () => apiAs<{ items: Story[] }>(token, 'GET', '/api/v1/stories/archive?limit=30');
  expect((await list()).map((row) => row.id)).toEqual([target.id, neighbor.id]);
  expect((await detail(target.id)).stories.map((row) => row.id)).toEqual([targetStory.id]);
  await signIn(page, account);
  await page.goto('/stories/archive');
  const highlights = page.locator('main#main section[aria-labelledby=archive-highlights]');
  const selected = highlights.getByRole('listitem').filter({
    has: page.getByRole('button', { name: 'Move ' + targetTitle + ' later', exact: true }),
  });
  await expect(selected).toHaveCount(1);
  const choose = selected.getByRole('button', { name: 'Delete highlight', exact: true });
  const confirm = selected.getByRole('button', { name: 'Yes, delete it', exact: true });
  await expect(choose).toBeEnabled();
  await choose.click();
  await expect(
    selected.getByText(
      'Remove “' + targetTitle + '” from your highlights? Its stories stay in your archive.',
      { exact: true },
    ),
  ).toBeVisible();
  await selected.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  expect((await list()).map((row) => row.id)).toEqual([target.id, neighbor.id]);

  await choose.click();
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
  await confirm.click();
  await expect(selected.getByRole('alert')).toContainText(
    'We couldn’t confirm that this highlight was removed. Review your archive before trying again.',
  );
  await expect(selected.getByRole('textbox', { name: 'Highlight name', exact: true })).toHaveValue(
    targetTitle,
  );
  await expect(confirm).toBeDisabled();
  expect(writes).toBe(1);
  const remaining = await list();
  expect(remaining).toHaveLength(1);
  expect(remaining[0]).toMatchObject({
    id: neighbor.id,
    ownerId: owner,
    title: neighborTitle,
    audience: 'FRIENDS',
    storyCount: 1,
    position: 0,
  });
  expect((await detail(neighbor.id)).stories.map((row) => row.id)).toEqual([neighborStory.id]);
  expect((await archive()).items.map((row) => row.id).sort()).toEqual(
    [targetStory.id, neighborStory.id].sort(),
  );
  const next = context.waitForEvent('page');
  await selected
    .getByRole('link', { name: 'Review highlights (opens in a new tab)', exact: true })
    .click();
  const review = await next;
  await review.waitForURL('**/stories/archive');
  const fresh = review.locator('main#main section[aria-labelledby=archive-highlights]');
  await expect(fresh.getByRole('textbox', { name: 'Highlight name', exact: true })).toHaveCount(1);
  await expect(fresh.getByRole('textbox', { name: 'Highlight name', exact: true })).toHaveValue(
    neighborTitle,
  );
  const own = review.locator('main#main section[aria-labelledby=archive-stories]');
  await expect(own.getByText(targetText, { exact: true })).toBeVisible();
  await expect(own.getByText(neighborText, { exact: true })).toBeVisible();
  expect((await list()).map((row) => row.id)).toEqual([neighbor.id]);
  expect(writes).toBe(1);
  await expect(confirm).toBeDisabled();
});
