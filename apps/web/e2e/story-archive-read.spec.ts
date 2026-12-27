import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Story = { id: string; authorId: string; kind: string; textBody?: string; expiresAt: string };
type Archive = { items: Story[]; nextCursor: string | null; totalCount: null };
test('own current archive renders live undeleted synthetic story, never a foreign archive row or fake highlight count', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic story archives',
  );
  const owner = await createVerifiedAccount('archiveowner');
  const other = await createVerifiedAccount('archiveother');
  const token = await tokenFor(owner),
    otherToken = await tokenFor(other);
  const ownerId = await userIdFor(token),
    otherId = await userIdFor(otherToken);
  const ownText = 'Own fixture archive story ' + owner.handle;
  const foreignText = 'Foreign fixture archive story ' + other.handle;
  const create = (actor: string, textBody: string) =>
    apiAs<Story>(actor, 'POST', '/api/v1/stories', { kind: 'TEXT', textBody, audience: 'FRIENDS' });
  const own = await create(token, ownText),
    foreign = await create(otherToken, foreignText);
  expect(own.authorId).toBe(ownerId);
  expect(foreign.authorId).toBe(otherId);
  const archive = (actor: string) =>
    apiAs<Archive>(actor, 'GET', '/api/v1/stories/archive?limit=30');
  const before = await archive(token),
    otherArchive = await archive(otherToken);
  expect(before).toMatchObject({
    items: [{ id: own.id, authorId: ownerId, textBody: ownText }],
    nextCursor: null,
    totalCount: null,
  });
  expect(otherArchive).toMatchObject({
    items: [{ id: foreign.id, authorId: otherId, textBody: foreignText }],
    nextCursor: null,
    totalCount: null,
  });
  expect(Date.parse(own.expiresAt)).toBeGreaterThan(Date.now());
  const highlights = () =>
    apiAs<unknown[]>(token, 'GET', '/api/v1/stories/users/' + ownerId + '/highlights');
  expect(await highlights()).toEqual([]);
  await signIn(page, owner);
  await page.goto('/stories/archive');
  const main = page.locator('main#main');
  await expect(main.getByRole('heading', { name: 'Story archive', exact: true })).toBeVisible();
  await expect(main.getByText(ownText, { exact: true })).toHaveCount(1);
  await expect(main.getByText(ownText, { exact: true })).toBeVisible();
  await expect(main.getByText(foreignText, { exact: true })).toHaveCount(0);
  await expect(
    main.getByText('You have no highlights yet. Select stories above to create one.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(main.getByRole('button', { name: /Story from/ })).toHaveCount(1);
  expect(await archive(token)).toMatchObject({
    items: [{ id: own.id, authorId: ownerId, textBody: ownText }],
    nextCursor: null,
    totalCount: null,
  });
  expect(await archive(otherToken)).toMatchObject({
    items: [{ id: foreign.id, authorId: otherId, textBody: foreignText }],
    nextCursor: null,
    totalCount: null,
  });
  expect(await highlights()).toEqual([]);
});
