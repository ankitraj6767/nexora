import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

type Poll = {
  options: string[];
  canVote: boolean;
  counts?: number[] | null;
  totalVotes?: number | null;
  viewerVote?: number | null;
};
type Story = {
  id: string;
  authorId: string;
  stickers: { id: string; kind: string; poll?: Poll }[];
};

test('one real story vote discloses its exact tally, an unvoted viewer sees none, and a lost committed vote does not fabricate results', async ({
  browser,
  page,
}, testInfo) => {
  test.slow();
  const author = await createVerifiedAccount('e2epollstorya');
  const reader = await createVerifiedAccount('e2epollstoryb');
  const second = await createVerifiedAccount('e2epollstoryc');
  const authorToken = await tokenFor(author);
  const token = await tokenFor(reader);
  const secondToken = await tokenFor(second);
  const story = await apiAs<Story>(authorToken, 'POST', '/api/v1/stories', {
    kind: 'TEXT',
    textBody: 'A real story poll',
    audience: 'PUBLIC',
    stickers: [
      {
        kind: 'POLL',
        payload: { question: 'Pick one', options: ['First', 'Second'] },
        positionX: 0.5,
        positionY: 0.5,
      },
    ],
  });
  const stickerId = story.stickers.find((s) => s.kind === 'POLL')!.id;
  const pollFor = async (t: string) => {
    const list = await apiAs<Story[]>(t, 'GET', `/api/v1/stories/users/${story.authorId}`);
    return list.find((s) => s.id === story.id)?.stickers.find((s) => s.id === stickerId)?.poll;
  };
  await signIn(page, reader);
  await page.goto(`/stories/${story.authorId}`);
  const group = page.locator('main').getByRole('group', { name: 'Poll: Pick one' });
  await expect(group.getByRole('button', { name: 'First' })).toBeVisible();
  const initial = await pollFor(token);
  expect(initial?.canVote).toBe(true);
  expect(initial?.counts ?? null).toBeNull();
  expect(initial?.totalVotes ?? null).toBeNull();
  await expect(group.getByRole('list', { name: 'Poll results' })).toHaveCount(0);
  await group.getByRole('button', { name: 'First' }).click();
  await expect(group.getByRole('list', { name: 'Poll results' })).toBeVisible();
  expect(await pollFor(token)).toMatchObject({
    canVote: false,
    viewerVote: 0,
    counts: [1, 0],
    totalVotes: 1,
  });
  await expect(group.getByText('(your vote)', { exact: true })).toBeAttached();
  await expect(group.getByRole('button', { name: 'First' })).toHaveCount(0);
  expect((await pollFor(secondToken))?.counts ?? null).toBeNull();
  expect((await pollFor(secondToken))?.totalVotes ?? null).toBeNull();

  const mobile = testInfo.project.name === 'mobile';
  const otherContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize() ?? undefined,
    isMobile: mobile,
    hasTouch: mobile,
  });
  try {
    const other = await otherContext.newPage();
    await signIn(other, second);
    await other.goto(`/stories/${story.authorId}`);
    const otherGroup = other.locator('main').getByRole('group', { name: 'Poll: Pick one' });
    await expect(otherGroup.getByRole('button', { name: 'Second' })).toBeVisible();
    await expect(otherGroup.getByRole('list', { name: 'Poll results' })).toHaveCount(0);
    let writes = 0;
    await other.route(`**/stories/${story.authorId}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(stickerId)) {
        await route.continue();
        return;
      }
      writes += 1;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await otherGroup.getByRole('button', { name: 'Second' }).click();
    await expect(otherGroup.getByRole('alert')).toContainText('We couldn’t confirm your vote.');
    await expect(otherGroup.getByRole('button', { name: 'First' })).toBeDisabled();
    await expect(otherGroup.getByRole('button', { name: 'Second' })).toBeDisabled();
    await expect(otherGroup.getByRole('list', { name: 'Poll results' })).toHaveCount(0);
    expect(writes).toBe(1);
    expect(await pollFor(secondToken)).toMatchObject({
      viewerVote: 1,
      canVote: false,
      counts: [1, 1],
      totalVotes: 2,
    });
    expect(await pollFor(authorToken)).toMatchObject({
      canVote: false,
      counts: [1, 1],
      totalVotes: 2,
    });
    await other.reload();
    await expect(otherGroup.getByRole('list', { name: 'Poll results' })).toBeVisible();
    await expect(otherGroup.getByRole('button', { name: 'Second' })).toHaveCount(0);
    expect(writes).toBe(1);
  } finally {
    await otherContext.close();
  }
});
