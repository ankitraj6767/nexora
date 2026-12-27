import { expect, test } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
type Story = { id: string; authorId: string; textBody: string };
type Highlight = {
  id: string;
  ownerId: string;
  title: string;
  storyCount: number;
  cover?: { storyId: string };
};
for (const lost of [false, true]) {
  test(`own selected story deletion ${lost ? 'committed response lost' : 'confirmed'} preserves other story and current highlight projection without replay`, async ({
    page,
  }) => {
    test.slow();
    const backend = new URL(API_URL);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        backend.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
      'Uses only disposable loopback synthetic story deletion',
    );
    const account = await createVerifiedAccount(lost ? 'storydeletelost' : 'storydeleteok');
    const token = await tokenFor(account),
      owner = await userIdFor(token);
    const firstText = 'Selected synthetic story ' + account.handle,
      secondText = 'Retained synthetic story ' + account.handle;
    const make = (textBody: string) =>
      apiAs<Story>(token, 'POST', '/api/v1/stories', {
        kind: 'TEXT',
        textBody,
        audience: 'FRIENDS',
      });
    const first = await make(firstText),
      second = await make(secondText);
    expect(first.authorId).toBe(owner);
    expect(second.authorId).toBe(owner);
    const title = 'Synthetic story highlight';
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
    const live = () => apiAs<Story[]>(token, 'GET', '/api/v1/stories/users/' + owner);
    const archive = () =>
      apiAs<{ items: Story[]; nextCursor: string | null; totalCount: null }>(
        token,
        'GET',
        '/api/v1/stories/archive?limit=30',
      );
    const detail = () =>
      apiAs<{ highlight: Highlight; stories: Story[] }>(
        token,
        'GET',
        '/api/v1/stories/highlights/' + highlight.id,
      );
    expect((await live()).map((row) => row.id)).toEqual([first.id, second.id]);
    expect((await detail()).stories.map((row) => row.id)).toEqual([first.id, second.id]);
    await signIn(page, account);
    const path = '/stories/' + owner;
    await page.goto(path);
    const main = page.locator('main#main');
    await expect(main.getByText(firstText, { exact: true })).toBeVisible();
    const choose = main.getByRole('button', { name: 'Delete story', exact: true });
    await expect(choose).toBeEnabled();
    await choose.click();
    const dialog = page.getByRole('dialog', { name: 'Delete this story?', exact: true });
    await expect(
      dialog.getByText(
        'This story will no longer appear in Stories, your archive or highlights where it appears. Other stories and highlights are not deleted.',
        { exact: true },
      ),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect((await live()).map((row) => row.id)).toEqual([first.id, second.id]);
    await choose.click();
    let writes = 0;
    if (lost) {
      await page.route(
        (url) => url.pathname === path,
        async (route) => {
          if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) {
            await route.continue();
            return;
          }
          writes++;
          const response = await route.fetch({ maxRedirects: 0 });
          expect(response.status()).toBe(200);
          await route.abort('failed');
        },
      );
    }
    await dialog.getByRole('button', { name: 'Yes, delete story', exact: true }).click();
    const message = lost
      ? 'We couldn’t confirm that this story was removed. Review your current Stories or archive before trying again.'
      : 'Story removed. Review your current Stories or archive.';
    const review = main.getByRole(lost ? 'alert' : 'status').filter({ hasText: message });
    await expect(review.getByText(message, { exact: true })).toBeVisible();
    await expect(main.getByText(firstText, { exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Delete story', exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Next story', exact: true })).toHaveCount(0);
    clearRateLimits();
    const gone = await fetch(API_URL + '/api/v1/stories/' + first.id, {
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      },
    });
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({ error: { code: 'STORY_NOT_FOUND' } });
    expect((await live()).map((row) => row.id)).toEqual([second.id]);
    const current = await archive();
    expect(current.items.map((row) => row.id)).toEqual([second.id]);
    expect(current.nextCursor).toBeNull();
    const currentHighlight = await detail();
    expect(currentHighlight.highlight).toMatchObject({
      id: highlight.id,
      ownerId: owner,
      title,
      storyCount: 1,
      cover: { storyId: second.id },
    });
    expect(currentHighlight.stories.map((row) => row.id)).toEqual([second.id]);
    if (lost) expect(writes).toBe(1);
    const navigation = page.waitForResponse(
      (response) =>
        response.request().isNavigationRequest() &&
        new URL(response.url()).pathname === '/stories/archive' &&
        response.status() === 200,
    );
    await review.getByRole('link', { name: 'Story archive', exact: true }).click();
    await navigation;
    const ownArchive = page.locator('main#main section[aria-labelledby=archive-stories]');
    await expect(ownArchive.getByText(secondText, { exact: true })).toBeVisible();
    await expect(ownArchive.getByText(firstText, { exact: true })).toHaveCount(0);
    if (lost) expect(writes).toBe(1);
  });
}
