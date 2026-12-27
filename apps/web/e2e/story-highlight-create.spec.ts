import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Highlight = {
  id: string;
  ownerId: string;
  title: string;
  audience: string;
  storyCount: number;
  cover?: { storyId: string };
};
type Story = { id: string; authorId: string; textBody: string };
test('one exact own highlight create and committed lost create retain draft, review independent ordered membership without replay', async ({
  page,
  context,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic highlight and story fixtures',
  );
  const account = await createVerifiedAccount('e2ehighlight');
  const token = await tokenFor(account),
    owner = await userIdFor(token);
  const firstText = 'Fixture highlight first ' + account.handle,
    secondText = 'Fixture highlight second ' + account.handle;
  const make = (textBody: string) =>
    apiAs<Story>(token, 'POST', '/api/v1/stories', { kind: 'TEXT', textBody, audience: 'FRIENDS' });
  const first = await make(firstText),
    second = await make(secondText);
  expect(first.authorId).toBe(owner);
  expect(second.authorId).toBe(owner);
  const list = () =>
    apiAs<Highlight[]>(token, 'GET', '/api/v1/stories/users/' + owner + '/highlights');
  const detail = (id: string) =>
    apiAs<{ highlight: Highlight; stories: Story[] }>(
      token,
      'GET',
      '/api/v1/stories/highlights/' + id,
    );
  expect(await list()).toEqual([]);
  await signIn(page, account);
  await page.goto('/stories/archive');
  const main = page.locator('main#main');
  const firstTile = main.getByRole('button', { name: /Story from/ }).filter({ hasText: firstText });
  const secondTile = main
    .getByRole('button', { name: /Story from/ })
    .filter({ hasText: secondText });
  await expect(firstTile).toBeEnabled();
  await firstTile.click();
  await secondTile.click();
  await expect(firstTile).toHaveAttribute('aria-pressed', 'true');
  await expect(secondTile).toHaveAttribute('aria-pressed', 'true');
  await main.getByRole('button', { name: 'Add to highlight', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to highlight', exact: true });
  const title = dialog.getByRole('textbox', { name: 'Highlight name', exact: true });
  const audience = dialog.getByLabel('Who can see it', { exact: true });
  const create = dialog.getByRole('button', { name: 'Create highlight', exact: true });
  const confirmedTitle = 'Confirmed fixture highlight';
  await title.fill(confirmedTitle);
  await audience.selectOption('FRIENDS');
  await expect(create).toBeEnabled();
  await create.click();
  await expect(dialog).toBeHidden();
  await expect(
    main
      .locator('section[aria-labelledby=archive-stories]')
      .getByRole('status')
      .getByText('Highlight created.', { exact: true }),
  ).toBeVisible();
  const confirmed = await list();
  expect(confirmed).toHaveLength(1);
  expect(confirmed[0]).toMatchObject({
    ownerId: owner,
    title: confirmedTitle,
    audience: 'FRIENDS',
    storyCount: 2,
    cover: { storyId: first.id },
  });
  const confirmedId = confirmed[0]?.id;
  if (!confirmedId) throw Error('Missing synthetic confirmed highlight');
  expect((await detail(confirmedId)).stories.map((row) => row.id)).toEqual([first.id, second.id]);
  await expect(main.getByRole('textbox', { name: 'Highlight name', exact: true })).toHaveValue(
    confirmedTitle,
  );

  // Exercise the exact confirmed highlight route without disturbing the original
  // archive draft or issuing another content mutation. Playback preserves native item order.
  const play = main.getByRole('link', { name: 'Play', exact: true });
  await expect(play).toHaveCount(1);
  const confirmedPath = '/stories/highlights/' + confirmedId;
  await expect(play).toHaveAttribute('href', confirmedPath);
  const playback = await context.newPage();
  try {
    await playback.goto(confirmedPath);
    const viewerMain = playback.locator('main#main');
    await expect(
      viewerMain.getByRole('heading', { name: confirmedTitle, exact: true }),
    ).toBeVisible();
    await expect(viewerMain.getByText(firstText, { exact: true })).toBeVisible();
    await expect(viewerMain.getByText(secondText, { exact: true })).toHaveCount(0);
    await expect(viewerMain.getByRole('button', { name: 'Viewers', exact: true })).toBeEnabled();
    await expect(
      viewerMain.getByRole('button', { name: 'Delete story', exact: true }),
    ).toBeEnabled();
    await viewerMain.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(viewerMain.getByText(secondText, { exact: true })).toBeVisible();
    await expect(viewerMain.getByText(firstText, { exact: true })).toHaveCount(0);
    expect((await detail(confirmedId)).stories.map((row) => row.id)).toEqual([first.id, second.id]);
  } finally {
    await playback.close();
  }

  const lostTitle = 'Lost fixture highlight';
  await firstTile.click();
  await expect(firstTile).toHaveAttribute('aria-pressed', 'true');
  await main.getByRole('button', { name: 'Add to highlight', exact: true }).click();
  await title.fill(lostTitle);
  await audience.selectOption('FOLLOWERS');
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
  await create.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'We couldn’t confirm that the highlight was created. Review your archive before trying again.',
  );
  await expect(title).toHaveValue(lostTitle);
  await expect(title).toBeDisabled();
  await expect(audience).toHaveValue('FOLLOWERS');
  await expect(audience).toBeDisabled();
  await expect(create).toBeDisabled();
  await expect(dialog.getByText('1 story selected', { exact: true })).toBeVisible();
  expect(writes).toBe(1);
  const latest = await list();
  expect(latest).toHaveLength(2);
  const committed = latest.find((row) => row.title === lostTitle);
  expect(committed).toMatchObject({
    ownerId: owner,
    title: lostTitle,
    audience: 'FOLLOWERS',
    storyCount: 1,
    cover: { storyId: first.id },
  });
  if (!committed) throw Error('Missing actual synthetic committed highlight');
  expect((await detail(committed.id)).stories.map((row) => row.id)).toEqual([first.id]);
  expect((await detail(confirmedId)).stories.map((row) => row.id)).toEqual([first.id, second.id]);
  const nextPage = context.waitForEvent('page');
  await dialog
    .getByRole('link', { name: 'Review highlights (opens in a new tab)', exact: true })
    .click();
  const review = await nextPage;
  await review.waitForURL('**/stories/archive');
  const fields = review
    .locator('main#main')
    .getByRole('textbox', { name: 'Highlight name', exact: true });
  await expect(fields).toHaveCount(2);
  await expect(fields.nth(0)).toHaveValue(confirmedTitle);
  await expect(fields.nth(1)).toHaveValue(lostTitle);
  expect(await list()).toHaveLength(2);
  expect(writes).toBe(1);
  await expect(title).toHaveValue(lostTitle);
  await expect(create).toBeDisabled();
});
