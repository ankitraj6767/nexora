import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Voting in polls: `PUT` / `DELETE /posts/{postId}/polls/{pollId}/vote`, driven from the post page.
 *
 * The poll is created over the API (the composer has its own coverage in interactions.spec.ts) and every UI step
 * is checked against the server's own `PollView`, so a card that only *looks* voted fails here.
 */
interface PollShape {
  id: string;
  multipleChoice: boolean;
  closed: boolean;
  totalVotes: number;
  resultsVisible: boolean;
  options: { id: string; label: string; voteCount?: number }[];
  viewerOptionIds?: string[];
}

async function pollAs(token: string, postId: string): Promise<PollShape> {
  const post = await apiAs<{ poll?: PollShape }>(token, 'GET', `/api/v1/posts/${postId}`);
  if (!post.poll) {
    throw new Error('The post has no poll');
  }
  return post.poll;
}

test.describe('poll voting', () => {
  test('a single-choice vote is cast, changed and withdrawn, and results appear after voting', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2epva');
    const voter = await createVerifiedAccount('e2epvb');
    const authorToken = await tokenFor(author);
    const voterToken = await tokenFor(voter);
    const question = `Tea or coffee ${Date.now()}`;
    const post = await apiAs<{ id: string; poll: PollShape }>(
      authorToken,
      'POST',
      '/api/v1/posts',
      {
        audience: 'PUBLIC',
        poll: { question, options: ['Tea', 'Coffee'], durationSeconds: 86_400 },
      },
    );
    const [tea, coffee] = post.poll.options;

    await signIn(page, voter);
    await page.goto(`/p/${post.id}`);

    // A radio group named by the question; results are withheld until the viewer votes.
    const pollCard = page.locator('main#main').getByRole('region', { name: question, exact: true });
    const ballot = pollCard.getByRole('group', { name: question, exact: true });
    await expect(ballot.getByRole('radio')).toHaveCount(2);
    await expect(
      pollCard.getByText('Results appear once you vote, or when the poll closes.', { exact: true }),
    ).toBeVisible();
    const initial = await pollAs(voterToken, post.id);
    expect(initial.resultsVisible).toBe(false);
    expect(initial.options.every((option) => option.voteCount == null)).toBe(true);

    // Keyboard: focus the first radio, arrow to the second, then submit.
    await expect(ballot.getByRole('radio', { name: 'Tea' })).toBeEnabled();
    await ballot.getByRole('radio', { name: 'Tea' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(ballot.getByRole('radio', { name: 'Coffee' })).toBeChecked();
    await pollCard.getByRole('button', { name: 'Vote', exact: true }).click();

    await expect(pollCard.getByRole('button', { name: 'Change vote', exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(pollCard.getByText('100%', { exact: true })).toBeVisible();
    await expect(pollCard.getByText('1 vote', { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await pollAs(voterToken, post.id)).viewerOptionIds)
      .toEqual([coffee?.id]);

    // Change of mind: still one voter, now on Tea.
    await pollCard.getByRole('button', { name: 'Change vote', exact: true }).click();
    await ballot.getByRole('radio', { name: 'Tea' }).check();
    await pollCard.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(pollCard.getByRole('button', { name: 'Change vote', exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect
      .poll(async () => {
        const poll = await pollAs(voterToken, post.id);
        return { chosen: poll.viewerOptionIds, total: poll.totalVotes };
      })
      .toEqual({ chosen: [tea?.id], total: 1 });

    // Withdraw: the ballot comes back and the headcount drops.
    await pollCard.getByRole('button', { name: 'Withdraw vote', exact: true }).click();
    await expect(ballot.getByRole('radio')).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect.poll(async () => (await pollAs(voterToken, post.id)).totalVotes).toBe(0);
    const withdrawn = await pollAs(voterToken, post.id);
    expect(withdrawn.viewerOptionIds).toEqual([]);
    expect(withdrawn.resultsVisible).toBe(false);
    expect(withdrawn.options.every((option) => option.voteCount == null)).toBe(true);

    // The "not available on the web" copy is gone for good.
    await expect(page.getByText(/not available on the web/i)).toHaveCount(0);
  });

  test('a multiple-choice poll takes several options as one ballot', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2epma');
    const voter = await createVerifiedAccount('e2epmb');
    const voterToken = await tokenFor(voter);
    const question = `Pick your snacks ${Date.now()}`;
    const post = await apiAs<{ id: string; poll: PollShape }>(
      await tokenFor(author),
      'POST',
      '/api/v1/posts',
      {
        audience: 'PUBLIC',
        poll: {
          question,
          options: ['Samosa', 'Pakora', 'Chai'],
          multipleChoice: true,
          durationSeconds: 86_400,
        },
      },
    );

    await signIn(page, voter);
    await page.goto(`/p/${post.id}`);
    const pollCard = page.locator('main#main').getByRole('region', { name: question, exact: true });
    const ballot = pollCard.getByRole('group', { name: question, exact: true });
    await expect(ballot.getByRole('checkbox')).toHaveCount(3);
    await expect(ballot.getByText('Choose one or more.', { exact: true })).toBeVisible();

    await ballot.getByRole('checkbox', { name: 'Samosa' }).check();
    await ballot.getByRole('checkbox', { name: 'Chai' }).check();
    await pollCard.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(pollCard.getByRole('button', { name: 'Change vote', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    const labels = new Map(post.poll.options.map((option) => [option.id, option.label]));
    await expect
      .poll(async () =>
        ((await pollAs(voterToken, post.id)).viewerOptionIds ?? [])
          .map((id) => labels.get(id))
          .sort(),
      )
      .toEqual(['Chai', 'Samosa']);
  });

  test('a signed-out reader sees the poll without a ballot', async ({ page }) => {
    const author = await createVerifiedAccount('e2epanon');
    const question = `Public poll ${Date.now()}`;
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      audience: 'PUBLIC',
      poll: { question, options: ['Yes', 'No'], durationSeconds: 86_400 },
    });
    await page.goto(`/p/${post.id}`);
    const pollCard = page.locator('main#main').getByRole('region', { name: question, exact: true });
    await expect(pollCard).toBeVisible();
    await expect(
      pollCard.getByText('Results are shown when the poll closes.', { exact: true }),
    ).toBeVisible();
    await expect(pollCard.getByRole('radio')).toHaveCount(0);
    await expect(pollCard.getByRole('button', { name: 'Vote', exact: true })).toHaveCount(0);
  });
});

test('an independently committed lost vote is locked until explicit native review, without a replay', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Disposable loopback synthetic poll only',
  );
  const author = await createVerifiedAccount('polllostauthor'),
    voter = await createVerifiedAccount('polllostvoter');
  const token = await tokenFor(voter);
  const question = 'Synthetic lost ballot ' + voter.handle;
  const post = await apiAs<{ id: string; poll: PollShape }>(
    await tokenFor(author),
    'POST',
    '/api/v1/posts',
    {
      audience: 'PUBLIC',
      poll: { question, options: ['One', 'Two'], durationSeconds: 86400 },
    },
  );
  const chosen = post.poll.options[1];
  expect(chosen).toBeDefined();
  await signIn(page, voter);
  await page.goto('/p/' + post.id);
  const card = page.locator('main#main').getByRole('region', { name: question, exact: true });
  const ballot = card.getByRole('group', { name: question, exact: true });
  await expect(ballot.getByRole('radio', { name: 'Two', exact: true })).toBeEnabled();
  await ballot.getByRole('radio', { name: 'Two', exact: true }).check();
  expect((await pollAs(token, post.id)).viewerOptionIds).toEqual([]);
  let writes = 0;
  await page.route(
    (url) => url.pathname === '/p/' + post.id,
    async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().headers()['next-action'] ||
        !route.request().postData()?.includes(post.poll.id)
      ) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    },
  );
  await card.getByRole('button', { name: 'Vote', exact: true }).click();
  await expect(
    card
      .getByRole('alert')
      .getByText('We couldn’t confirm the change to your vote. This card may be out of date.', {
        exact: true,
      }),
  ).toBeVisible();
  await expect(ballot.getByRole('radio', { name: 'Two', exact: true })).toBeChecked();
  await expect(card.getByRole('button', { name: 'Vote', exact: true })).toBeDisabled();
  await expect(card.getByText('100%', { exact: true })).toHaveCount(0);
  const durable = await pollAs(token, post.id);
  expect(durable.viewerOptionIds).toEqual([chosen?.id]);
  expect(durable.totalVotes).toBe(1);
  expect(durable.resultsVisible).toBe(true);
  expect(writes).toBe(1);
  const refreshed = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/p/' + post.id &&
      response.status() === 200,
  );
  await card.getByRole('link', { name: 'Check the current poll', exact: true }).click();
  await refreshed;
  await expect(card.getByRole('button', { name: 'Change vote', exact: true })).toBeVisible();
  await expect(card.getByText('100%', { exact: true })).toBeVisible();
  expect((await pollAs(token, post.id)).viewerOptionIds).toEqual([chosen?.id]);
  expect(writes).toBe(1);
});
