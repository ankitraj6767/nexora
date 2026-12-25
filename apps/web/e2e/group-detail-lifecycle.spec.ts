import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Participant = { userId: string; admin: boolean; left: boolean };
type Conversation = {
  id: string;
  title: string;
  type: string;
  ownRole: string;
  participants: Participant[];
};

test('group admin confirms exact partial add, rename, promotion, removal and leave with fresh persisted details', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses only disposable local API accounts',
  );
  // Five verified accounts, three independent friendships, asynchronous search indexing, and
  // five real browser mutations. This is one end-to-end lifecycle, not a redirected unit check.
  test.setTimeout(180_000);
  const query = 'groupadd' + randomBytes(2).toString('hex');
  const owner = await createVerifiedAccount('groupadmin');
  const promote = await createVerifiedAccount('groupup');
  const remove = await createVerifiedAccount('groupout');
  const allowed = await createVerifiedAccount(query);
  const omitted = await createVerifiedAccount(query);
  await befriend(owner, promote);
  await befriend(owner, remove);
  await befriend(owner, allowed);
  const ownerToken = await tokenFor(owner);
  const promoteToken = await tokenFor(promote);
  const removeToken = await tokenFor(remove);
  const ownerId = await userIdFor(ownerToken);
  const promoteId = await userIdFor(promoteToken);
  const removeId = await userIdFor(removeToken);
  const allowedId = await userIdFor(await tokenFor(allowed));
  const omittedId = await userIdFor(await tokenFor(omitted));
  const title = 'Group details ' + owner.handle;
  const created = await apiAs<{ conversation: Conversation; omittedMembers: number }>(
    ownerToken,
    'POST',
    '/api/v1/conversations/group',
    {
      title,
      memberIds: [promoteId, removeId],
    },
  );
  expect(created.omittedMembers).toBe(0);
  const id = created.conversation.id;
  const path = '/messages/' + id + '/details';
  const read = (token = ownerToken) =>
    apiAs<Conversation>(token, 'GET', '/api/v1/conversations/' + id);
  // Default group-add privacy is FRIENDS: the omitted account is not connected to this owner.
  // Searchability remains ordinary, so neither the candidate list nor the receipt identifies
  // which privacy setting refused a selected add.
  await eventually(async () => {
    const matches = await apiAs<{ results: { handle?: string }[] }>(
      ownerToken,
      'GET',
      '/api/v1/search/users?q=' + query + '&limit=15',
    );
    return (
      matches.results.some((row) => row.handle === allowed.handle) &&
      matches.results.some((row) => row.handle === omitted.handle)
    );
  });
  await signIn(page, owner);
  await page.goto(path);
  const main = page.locator('main#main');
  await expect(main.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const add = main.getByRole('region', { name: 'Add people', exact: true });
  await add.getByRole('searchbox').fill(query);
  await add.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(path + '\\?q=' + query + '$'));
  await add.getByRole('checkbox', { name: new RegExp(allowed.handle) }).check();
  await add.getByRole('checkbox', { name: new RegExp(omitted.handle) }).check();
  await add.getByRole('button', { name: 'Add 2 people', exact: true }).click();
  const outcome = add.getByText(/Add request completed\./);
  await expect(outcome).toContainText('1 person could not be added');
  await expect(outcome).not.toContainText(omitted.handle);
  await expect(outcome).not.toContainText(allowed.handle);
  await expect(add.getByRole('checkbox')).toHaveCount(0);
  const afterAdd = await read();
  expect(afterAdd.participants.some((row) => row.userId === allowedId && !row.left)).toBe(true);
  expect(afterAdd.participants.some((row) => row.userId === omittedId && !row.left)).toBe(false);
  await add.getByRole('link', { name: 'Open group details', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(path + '$'));
  const roster = main.getByRole('region', { name: 'Members', exact: true });
  const memberRow = (handle: string) =>
    roster.getByRole('listitem').filter({ hasText: '@' + handle });
  await expect(memberRow(allowed.handle)).toBeVisible();
  await expect(memberRow(omitted.handle)).toHaveCount(0);

  const renamed = 'Renamed group ' + owner.handle;
  await main.getByLabel('Group name', { exact: true }).fill(renamed);
  await main.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(main.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
  expect((await read()).title).toBe(renamed);

  const promoter = memberRow(promote.handle);
  await promoter.getByRole('button', { name: 'Make admin', exact: true }).click();
  await expect(promoter.getByText('Admin', { exact: true })).toBeVisible();
  await expect(promoter.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  expect((await read()).participants.find((row) => row.userId === promoteId)?.admin).toBe(true);
  expect((await read(promoteToken)).ownRole).toBe('ADMIN');
  await expect(
    apiAs(ownerToken, 'DELETE', `/api/v1/conversations/${id}/members/${promoteId}`),
  ).rejects.toThrow('403');

  const removable = memberRow(remove.handle);
  await removable.getByRole('button', { name: /Remove .* from the group/ }).click();
  await expect(removable.getByText(/They lose access to this conversation/)).toBeVisible();
  await removable.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await read()).participants.find((row) => row.userId === removeId)?.left).toBe(false);
  await removable.getByRole('button', { name: /Remove .* from the group/ }).click();
  await removable.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect
    .poll(async () =>
      (await read()).participants.some((row) => row.userId === removeId && !row.left),
    )
    .toBe(false);
  await expect(removable.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  await expect(read(removeToken)).rejects.toThrow('404');
  await expect(
    apiAs(removeToken, 'PATCH', '/api/v1/conversations/' + id, { title: 'Not authorized' }),
  ).rejects.toThrow('404');
  expect((await read()).title).toBe(renamed);

  const settings = main.getByRole('region', { name: 'Your settings', exact: true });
  await settings.getByRole('button', { name: 'Leave group', exact: true }).click();
  await expect(settings.getByText('Leave this group?', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Leave group', exact: true }).click();
  await expect(page).toHaveURL(/\/messages$/);
  await expect(main.getByRole('link', { name: renamed, exact: true })).toHaveCount(0);
  await expect(read(ownerToken)).rejects.toThrow('404');
  const remaining = await read(promoteToken);
  expect(remaining.ownRole).toBe('ADMIN');
  expect(remaining.title).toBe(renamed);
  expect(remaining.participants.some((row) => row.userId === ownerId && !row.left)).toBe(false);
});
