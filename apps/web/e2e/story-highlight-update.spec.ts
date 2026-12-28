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
test('sparse confirmed highlight audience and cover preserve unrelated rename draft; committed lost rename locks review without replay', async ({
  page,
  context,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic highlight settings',
  );
  const account = await createVerifiedAccount('e2ehighlightupdate');
  const token = await tokenFor(account),
    owner = await userIdFor(token);
  const firstText = 'First cover fixture ' + account.handle,
    secondText = 'Selected cover fixture ' + account.handle;
  const make = (textBody: string) =>
    apiAs<Story>(token, 'POST', '/api/v1/stories', { kind: 'TEXT', textBody, audience: 'FRIENDS' });
  const first = await make(firstText),
    second = await make(secondText);
  expect(first.authorId).toBe(owner);
  expect(second.authorId).toBe(owner);
  const originalTitle = 'Synthetic initial highlight';
  const highlight = await apiAs<Highlight>(token, 'POST', '/api/v1/stories/highlights', {
    title: originalTitle,
    audience: 'FRIENDS',
    storyIds: [first.id, second.id],
  });
  expect(highlight).toMatchObject({
    ownerId: owner,
    title: originalTitle,
    audience: 'FRIENDS',
    storyCount: 2,
    cover: { storyId: first.id },
  });
  const read = () =>
    apiAs<{ highlight: Highlight; stories: Story[] }>(
      token,
      'GET',
      '/api/v1/stories/highlights/' + highlight.id,
    );
  await signIn(page, account);
  await page.goto('/stories/archive');
  const main = page.locator('main#main');
  const highlights = main.locator('section[aria-labelledby=archive-highlights]');
  const title = highlights.getByRole('textbox', { name: 'Highlight name', exact: true });
  const audience = highlights.getByLabel('Who can see it', { exact: true });
  const save = highlights.getByRole('button', { name: 'Save changes', exact: true });
  const status = main.locator('section[aria-labelledby=archive-stories]').getByRole('status');
  await expect(title).toBeEnabled();
  const unsaved = 'Unsubmitted rename draft';
  await title.clear();
  await title.pressSequentially(unsaved);
  await expect(title).toHaveValue(unsaved);
  await audience.selectOption('FOLLOWERS');
  await expect(status.getByText('Highlight saved.', { exact: true })).toBeVisible();
  await expect(title).toBeEnabled();
  await expect(title).toHaveValue(unsaved);
  await expect(audience).toHaveValue('FOLLOWERS');
  expect((await read()).highlight).toMatchObject({
    id: highlight.id,
    ownerId: owner,
    title: originalTitle,
    audience: 'FOLLOWERS',
    storyCount: 2,
    cover: { storyId: first.id },
  });

  await highlights.getByRole('button', { name: 'Edit stories', exact: true }).click();
  const selected = highlights.locator('li[aria-label]').filter({ hasText: secondText });
  await expect(selected).toHaveCount(1);
  await selected.getByRole('button', { name: 'Make cover', exact: true }).click();
  await expect(selected.getByRole('button', { name: 'Cover', exact: true })).toBeDisabled();
  await expect(title).toBeEnabled();
  await expect(title).toHaveValue(unsaved);
  const current = await read();
  expect(current.highlight).toMatchObject({
    id: highlight.id,
    title: originalTitle,
    audience: 'FOLLOWERS',
    storyCount: 2,
    cover: { storyId: second.id },
  });
  expect(current.stories.map((row) => row.id)).toEqual([first.id, second.id]);

  const lost = 'Committed lost rename fixture';
  await title.clear();
  await title.pressSequentially(lost);
  await expect(title).toHaveValue(lost);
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
  await save.click();
  await expect(highlights.getByRole('alert')).toContainText(
    'We couldn’t confirm this highlight change. Review your archive before trying again.',
  );
  await expect(title).toHaveValue(lost);
  await expect(title).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(audience).toBeDisabled();
  expect(writes).toBe(1);
  const persisted = await read();
  expect(persisted.highlight).toMatchObject({
    id: highlight.id,
    ownerId: owner,
    title: lost,
    audience: 'FOLLOWERS',
    storyCount: 2,
    cover: { storyId: second.id },
  });
  expect(persisted.stories.map((row) => row.id)).toEqual([first.id, second.id]);
  const next = context.waitForEvent('page');
  await highlights
    .getByRole('link', { name: 'Review highlights (opens in a new tab)', exact: true })
    .click();
  const review = await next;
  await review.waitForURL('**/stories/archive');
  const fresh = review.locator('main#main section[aria-labelledby=archive-highlights]');
  await expect(fresh.getByRole('textbox', { name: 'Highlight name', exact: true })).toHaveValue(
    lost,
  );
  await expect(fresh.getByLabel('Who can see it', { exact: true })).toHaveValue('FOLLOWERS');
  await fresh.getByRole('button', { name: 'Edit stories', exact: true }).click();
  await expect(
    fresh
      .locator('li[aria-label]')
      .filter({ hasText: secondText })
      .getByRole('button', { name: 'Cover', exact: true }),
  ).toBeDisabled();
  expect((await read()).stories.map((row) => row.id)).toEqual([first.id, second.id]);
  expect(writes).toBe(1);
  await expect(title).toHaveValue(lost);
  await expect(save).toBeDisabled();
});
