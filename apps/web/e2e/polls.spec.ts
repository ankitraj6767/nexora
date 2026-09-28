import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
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
    const ballot = page.getByRole('group', { name: question });
    await expect(ballot.getByRole('radio')).toHaveCount(2);
    await expect(
      page.getByText('Results appear once you vote, or when the poll closes.'),
    ).toBeVisible();

    // Keyboard: focus the first radio, arrow to the second, then submit.
    await ballot.getByRole('radio', { name: 'Tea' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(ballot.getByRole('radio', { name: 'Coffee' })).toBeChecked();
    await page.getByRole('button', { name: 'Vote', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Change vote' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('100%')).toBeVisible();
    await expect(page.getByText('1 vote', { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await pollAs(voterToken, post.id)).viewerOptionIds)
      .toEqual([coffee?.id]);

    // Change of mind: still one voter, now on Tea.
    await page.getByRole('button', { name: 'Change vote' }).click();
    await page.getByRole('radio', { name: 'Tea' }).check();
    await page.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Change vote' })).toBeVisible({
      timeout: 15_000,
    });
    await expect
      .poll(async () => {
        const poll = await pollAs(voterToken, post.id);
        return { chosen: poll.viewerOptionIds, total: poll.totalVotes };
      })
      .toEqual({ chosen: [tea?.id], total: 1 });

    // Withdraw: the ballot comes back and the headcount drops.
    await page.getByRole('button', { name: 'Withdraw vote' }).click();
    await expect(page.getByRole('group', { name: question }).getByRole('radio')).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect.poll(async () => (await pollAs(voterToken, post.id)).totalVotes).toBe(0);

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
    const ballot = page.getByRole('group', { name: question });
    await expect(ballot.getByRole('checkbox')).toHaveCount(3);
    await expect(page.getByText('Choose one or more.')).toBeVisible();

    await ballot.getByRole('checkbox', { name: 'Samosa' }).check();
    await ballot.getByRole('checkbox', { name: 'Chai' }).check();
    await page.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Change vote' })).toBeVisible({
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
    await expect(page.getByText(question)).toBeVisible();
    await expect(page.getByRole('radio')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Vote', exact: true })).toHaveCount(0);
  });
});
