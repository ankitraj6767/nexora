import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor } from './helpers/graph';
import { apiAs, eventually } from './helpers/api';

test('create a group once from selected people and open its confirmed conversation', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses only disposable local API accounts',
  );
  test.slow();
  const query = 'grp' + randomBytes(4).toString('hex');
  const creator = await createVerifiedAccount('groupcreator');
  const first = await createVerifiedAccount(query + 'a');
  const second = await createVerifiedAccount(query + 'b');
  await befriend(creator, first);
  await befriend(creator, second);
  const token = await tokenFor(creator);
  await eventually(async () => {
    const search = await apiAs<{ results: { handle?: string }[] }>(
      token,
      'GET',
      `/api/v1/search/users?q=${query}&limit=25`,
    );
    const handles = search.results.map((result) => result.handle);
    return handles.includes(first.handle) && handles.includes(second.handle);
  });
  await signIn(page, creator);
  await page.goto(`/messages/new?q=${first.handle}`);
  const main = page.getByRole('main');
  await main.getByRole('checkbox', { name: new RegExp(first.handle) }).check();
  const search = main.getByRole('search');
  const field = search.getByRole('searchbox');
  const absentQuery = 'zxq' + randomBytes(12).toString('hex');
  await field.fill(absentQuery);
  await search.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    main.getByText(`No people found for “${absentQuery}”.`, { exact: true }),
  ).toBeVisible();
  await expect(main.getByRole('checkbox')).toHaveCount(0);
  await expect(main.getByRole('button', { name: /Remove.*Playwright Probe/i })).toHaveCount(1);
  await field.fill(second.handle);
  await search.getByRole('button', { name: 'Search', exact: true }).click();
  await main.getByRole('checkbox', { name: new RegExp(second.handle) }).check();
  await field.fill(first.handle);
  await search.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(main.getByRole('checkbox', { name: new RegExp(first.handle) })).toBeChecked();

  const title = 'Group receipt ' + query;
  await main.getByLabel('Group name').fill(title);
  await main.getByRole('button', { name: 'Create group', exact: true }).click();
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1);
  await expect(main.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(main.getByLabel('Write a message')).toBeVisible();
  const inbox = await apiAs<{ id: string; title?: string; type: string }[]>(
    token,
    'GET',
    '/api/v1/conversations?limit=20',
  );
  expect(inbox.filter((row) => row.title === title)).toEqual([
    expect.objectContaining({ id, type: 'GROUP' }),
  ]);
  await page.reload();
  await expect(main.getByRole('heading', { name: title, exact: true })).toBeVisible();
});
