import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Share = {
  id: string;
  authorId: string;
  kind: string;
  body?: string;
  isOwn: boolean;
  audience: string;
  originalPost?: { id: string; unavailable: boolean };
};
const audienceLabel: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Specific people',
};
function guard() {
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Disposable loopback synthetic posts only',
  );
}
test('an existing repost returns the same native stored audience rather than changing it to the new request', async ({
  page,
}) => {
  test.slow();
  guard();
  const author = await createVerifiedAccount('existingrepostauthor'),
    reader = await createVerifiedAccount('existingrepostreader');
  const token = await tokenFor(reader),
    viewerId = await userIdFor(token);
  const source = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
    body: 'Synthetic original ' + reader.handle,
    audience: 'PUBLIC',
  });
  const previous = await apiAs<Share>(token, 'POST', `/api/v1/posts/${source.id}/share`, {
    audience: 'PUBLIC',
  });
  expect(previous).toMatchObject({
    authorId: viewerId,
    kind: 'REPOST',
    isOwn: true,
    originalPost: { id: source.id, unavailable: false },
  });
  await signIn(page, reader);
  await page.goto('/p/' + source.id);
  const main = page.locator('main#main');
  await main.getByRole('button', { name: /^Share/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Share this post', exact: true });
  const audience = dialog.getByLabel('Who can see your repost', { exact: true });
  await expect(audience).toBeEnabled();
  await audience.selectOption('PRIVATE');
  await expect(
    dialog.getByText(
      'An existing repost is returned unchanged, including its stored audience. A quote creates a separate post.',
      { exact: true },
    ),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Repost', exact: true }).click();
  await expect(
    dialog.getByText('Your repost is confirmed. It may already have existed.', { exact: true }),
  ).toBeVisible();
  const own = await apiAs<Share[]>(token, 'GET', `/api/v1/posts/by/${viewerId}?limit=5`);
  const same = own.filter((item) => item.kind === 'REPOST' && item.originalPost?.id === source.id);
  expect(same).toHaveLength(1);
  expect(same[0]).toMatchObject({
    id: previous.id,
    authorId: viewerId,
    isOwn: true,
    audience: previous.audience,
  });
  expect(audienceLabel[previous.audience]).toBeDefined();
  await expect(
    dialog.getByText(
      `Stored audience: ${audienceLabel[previous.audience]}. Current privacy settings and the original post’s visibility may restrict who can see it.`,
      { exact: true },
    ),
  ).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Review your post', exact: true })).toHaveAttribute(
    'href',
    '/p/' + previous.id,
  );
});
for (const lost of [false, true]) {
  test(`quote ${lost ? 'committed lost response' : 'exact confirmed'} retains native association and never replays an uncertain draft`, async ({
    page,
    context,
  }) => {
    test.slow();
    guard();
    const author = await createVerifiedAccount('quoteoriginalauthor'),
      reader = await createVerifiedAccount(lost ? 'quotelostreader' : 'quotereader');
    const token = await tokenFor(reader),
      viewerId = await userIdFor(token);
    const source = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: 'Synthetic original ' + reader.handle,
      audience: 'PUBLIC',
    });
    const raw = 'Synthetic exact quote ' + reader.handle;
    await signIn(page, reader);
    await page.goto('/p/' + source.id);
    const main = page.locator('main#main'),
      open = main.getByRole('button', { name: /^Share/ });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Share this post', exact: true });
    const audience = dialog.getByLabel('Who can see your repost', { exact: true });
    await expect(audience).toBeEnabled();
    await audience.selectOption('PUBLIC');
    await dialog.getByRole('button', { name: 'Quote', exact: true }).click();
    const draft = dialog.getByRole('textbox', { name: 'Your comment on this post', exact: true });
    await draft.pressSequentially(raw);
    await expect(draft).toHaveValue(raw);
    let writes = 0;
    await page.route(
      (url) => url.pathname === '/p/' + source.id,
      async (route) => {
        if (
          route.request().method() !== 'POST' ||
          !route.request().headers()['next-action'] ||
          !route.request().postData()?.includes(raw)
        ) {
          await route.continue();
          return;
        }
        writes++;
        if (!lost) {
          await route.continue();
          return;
        }
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },
    );
    const submit = dialog.getByRole('button', { name: 'Post quote', exact: true });
    await submit.click();
    if (lost) {
      await expect(
        dialog.getByText(
          'We couldn’t confirm this repost or quote. Review your profile before making another attempt.',
          { exact: true },
        ),
      ).toBeVisible();
      await expect(draft).toHaveValue(raw);
      await expect(draft).toHaveJSProperty('readOnly', true);
      await expect(submit).toBeDisabled();
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toBeHidden();
      await open.click();
      await expect(dialog).toBeVisible();
      await expect(draft).toHaveValue(raw);
      await expect(draft).toHaveJSProperty('readOnly', true);
      await expect(submit).toBeDisabled();
    } else await expect(dialog.getByText('Posted your quote.', { exact: true })).toBeVisible();
    const mine = () => apiAs<Share[]>(token, 'GET', `/api/v1/posts/by/${viewerId}?limit=5`);
    const matches = (await mine()).filter(
      (item) => item.kind === 'QUOTE' && item.originalPost?.id === source.id && item.body === raw,
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      authorId: viewerId,
      isOwn: true,
      body: raw,
      originalPost: { id: source.id, unavailable: false },
    });
    expect(writes).toBe(1);
    if (lost) {
      const review = dialog.getByRole('link', {
        name: 'Review your profile (opens in a new tab)',
        exact: true,
      });
      await expect(review).toHaveAttribute('href', '/u/' + reader.handle);
      const opened = context.waitForEvent('page');
      await review.click();
      const profile = await opened;
      try {
        await profile.waitForURL('**/u/' + reader.handle);
        await expect(profile.locator('main#main').getByText(raw, { exact: true })).toBeVisible();
      } finally {
        await profile.close();
      }
      await expect(draft).toHaveValue(raw);
      await dialog.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(dialog.getByRole('button', { name: 'Repost', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Quote', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: 'Send in a message', exact: true }),
      ).toBeVisible();
    } else {
      const actual = matches[0]?.audience ?? '';
      expect(audienceLabel[actual]).toBeDefined();
      await expect(
        dialog.getByText(
          `Stored audience: ${audienceLabel[actual]}. Current privacy settings and the original post’s visibility may restrict who can see it.`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        dialog.getByRole('link', { name: 'Review your post', exact: true }),
      ).toHaveAttribute('href', '/p/' + matches[0]?.id);
    }
    expect(
      (await mine()).filter(
        (item) => item.kind === 'QUOTE' && item.originalPost?.id === source.id && item.body === raw,
      ),
    ).toHaveLength(1);
    expect(writes).toBe(1);
  });
}
