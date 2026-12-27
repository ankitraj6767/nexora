import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
type Story = { id: string; authorId: string };
type Highlight = {
  id: string;
  ownerId: string;
  title: string;
  position: number;
  storyCount: number;
};
test('confirmed exact highlight reorder and committed lost order keep last confirmed arrangement until current review, no replay', async ({
  page,
  context,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic highlight order',
  );
  const account = await createVerifiedAccount('e2ehighlightorder');
  const token = await tokenFor(account),
    owner = await userIdFor(token);
  const titles = [
    'Alpha fixture highlight',
    'Bravo fixture highlight',
    'Charlie fixture highlight',
  ];
  const rows: { highlight: Highlight; story: Story }[] = [];
  for (const title of titles) {
    const story = await apiAs<Story>(token, 'POST', '/api/v1/stories', {
      kind: 'TEXT',
      textBody: 'Own fixture ' + title,
      audience: 'FRIENDS',
    });
    expect(story.authorId).toBe(owner);
    const highlight = await apiAs<Highlight>(token, 'POST', '/api/v1/stories/highlights', {
      title,
      audience: 'FRIENDS',
      storyIds: [story.id],
    });
    expect(highlight).toMatchObject({
      ownerId: owner,
      title,
      position: rows.length,
      storyCount: 1,
    });
    rows.push({ highlight, story });
  }
  const [a, b, c] = rows;
  if (!a || !b || !c) throw Error('Missing synthetic order fixture');
  const list = () =>
    apiAs<Highlight[]>(token, 'GET', '/api/v1/stories/users/' + owner + '/highlights');
  const membership = async () => {
    for (const row of rows) {
      const current = await apiAs<{ highlight: Highlight; stories: Story[] }>(
        token,
        'GET',
        '/api/v1/stories/highlights/' + row.highlight.id,
      );
      expect(current.highlight).toMatchObject({
        id: row.highlight.id,
        ownerId: owner,
        title: row.highlight.title,
        storyCount: 1,
      });
      expect(current.stories.map((story) => story.id)).toEqual([row.story.id]);
    }
  };
  const exactOrder = async (expected: typeof rows) => {
    const current = await list();
    expect(
      current.map((row) => ({ id: row.id, ownerId: row.ownerId, position: row.position })),
    ).toEqual(
      expected.map((row, index) => ({ id: row.highlight.id, ownerId: owner, position: index })),
    );
  };
  await exactOrder([a, b, c]);
  await signIn(page, account);
  await page.goto('/stories/archive');
  const main = page.locator('main#main');
  const highlights = main.locator('section[aria-labelledby=archive-highlights]');
  const fields = highlights.getByRole('textbox', { name: 'Highlight name', exact: true });
  const expectOrder = async (expected: string[]) => {
    await expect(fields).toHaveCount(3);
    for (let i = 0; i < expected.length; i++) await expect(fields.nth(i)).toHaveValue(expected[i]!);
  };
  await expectOrder([a.highlight.title, b.highlight.title, c.highlight.title]);
  const move = highlights.getByRole('button', {
    name: 'Move ' + c.highlight.title + ' earlier',
    exact: true,
  });
  await expect(move).toBeEnabled();
  await move.click();
  await expect(
    main
      .locator('section[aria-labelledby=archive-stories]')
      .getByRole('status')
      .getByText('Highlight order saved.', { exact: true }),
  ).toBeVisible();
  await expectOrder([a.highlight.title, c.highlight.title, b.highlight.title]);
  await exactOrder([a, c, b]);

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
  const lost = highlights.getByRole('button', {
    name: 'Move ' + a.highlight.title + ' later',
    exact: true,
  });
  await lost.click();
  await expect(highlights.getByRole('alert')).toContainText(
    'We couldn’t confirm this highlight order. Review your archive before trying again.',
  );
  await expectOrder([a.highlight.title, c.highlight.title, b.highlight.title]);
  await expect(lost).toBeDisabled();
  expect(writes).toBe(1);
  await exactOrder([c, a, b]);
  await membership();
  const next = context.waitForEvent('page');
  await highlights
    .getByRole('link', { name: 'Review highlights (opens in a new tab)', exact: true })
    .click();
  const review = await next;
  await review.waitForURL('**/stories/archive');
  const fresh = review
    .locator('main#main section[aria-labelledby=archive-highlights]')
    .getByRole('textbox', { name: 'Highlight name', exact: true });
  await expect(fresh).toHaveCount(3);
  await expect(fresh.nth(0)).toHaveValue(c.highlight.title);
  await expect(fresh.nth(1)).toHaveValue(a.highlight.title);
  await expect(fresh.nth(2)).toHaveValue(b.highlight.title);
  await exactOrder([c, a, b]);
  expect(writes).toBe(1);
  await expect(lost).toBeDisabled();
});
