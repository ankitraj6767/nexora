import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Message = { id: string; body?: string; editedFlag: boolean; deletedForEveryone: boolean };
test('edit, forward, durable own hide and unsend confirm distinct persisted message outcomes', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses disposable local API accounts',
  );
  test.slow();
  const owner = await createVerifiedAccount('messageeditor');
  const friend = await createVerifiedAccount('messagefriend');
  const destination = await createVerifiedAccount('messageforward');
  await befriend(owner, friend);
  await befriend(owner, destination);
  const ownerToken = await tokenFor(owner),
    friendToken = await tokenFor(friend),
    destinationToken = await tokenFor(destination);
  const source = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/conversations/direct', {
    userId: await userIdFor(friendToken),
  });
  const target = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/conversations/direct', {
    userId: await userIdFor(destinationToken),
  });
  const endpoint = '/api/v1/conversations/' + source.id + '/messages',
    targetEndpoint = '/api/v1/conversations/' + target.id + '/messages';
  const first = 'Original text ' + Date.now(),
    revised = 'Revised text ' + Date.now(),
    received = 'Keep on other device ' + Date.now();
  const own = (await apiAs<{ message: Message }>(ownerToken, 'POST', endpoint, { body: first }))
    .message;
  const other = (
    await apiAs<{ message: Message }>(friendToken, 'POST', endpoint, { body: received })
  ).message;
  const read = (token: string, path = endpoint) => apiAs<Message[]>(token, 'GET', path);
  await signIn(page, owner);
  await page.goto('/messages/' + source.id);
  const main = page.locator('main#main');
  const row = (body: string) =>
    main.getByRole('listitem').filter({ has: page.getByText(body, { exact: true }) });
  const menu = async (body: string) => {
    const item = row(body);
    await expect(item).toBeVisible();
    await item.getByRole('button', { name: 'Message options', exact: true }).click();
    return item;
  };
  let item = await menu(first);
  await item.getByRole('button', { name: 'Edit', exact: true }).click();
  await item.getByRole('textbox', { name: 'Edit message' }).fill(revised);
  await item.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row(revised)).toBeVisible();
  await expect(row(first)).toHaveCount(0);
  expect((await read(friendToken)).find((m) => m.id === own.id)).toMatchObject({
    body: revised,
    editedFlag: true,
    deletedForEveryone: false,
  });

  item = await menu(revised);
  await item.getByRole('button', { name: 'Forward', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Forward message', exact: true });
  await expect(dialog).toBeVisible();
  const choice = dialog.getByRole('checkbox');
  // This account has exactly the source conversation and one eligible destination.
  await expect(choice).toHaveCount(1);
  await choice.check();
  await dialog.getByRole('button', { name: 'Forward', exact: true }).click();
  await expect(dialog.getByText(/^Sent to .+\.$/)).toBeVisible();
  const forwarded = (await read(destinationToken, targetEndpoint)).filter(
    (m) => m.body === revised,
  );
  expect(forwarded).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();

  item = await menu(received);
  await expect(item.getByRole('button', { name: 'Unsend', exact: true })).toHaveCount(0);
  await item.getByRole('button', { name: 'Hide for me', exact: true }).click();
  await expect(
    item.getByText(
      'Hide this message from your conversation permanently? Other participants will still see their copy.',
      { exact: true },
    ),
  ).toBeVisible();
  expect((await read(ownerToken)).some((m) => m.id === other.id)).toBe(true);
  await item.getByRole('button', { name: 'Hide for me', exact: true }).click();
  await expect(row(received)).toHaveCount(0);
  expect((await read(ownerToken)).some((m) => m.id === other.id)).toBe(false);
  expect((await read(friendToken)).find((m) => m.id === other.id)).toMatchObject({
    body: received,
    deletedForEveryone: false,
  });
  await page.reload();
  await expect(row(revised)).toBeVisible();
  await expect(row(received)).toHaveCount(0);

  item = await menu(revised);
  await item.getByRole('button', { name: 'Unsend', exact: true }).click();
  expect((await read(friendToken)).find((m) => m.id === own.id)?.deletedForEveryone).toBe(false);
  await item.getByRole('button', { name: 'Unsend', exact: true }).click();
  await expect(main.getByText('This message was unsent', { exact: false })).toBeVisible();
  await expect(row(revised)).toHaveCount(0);
  expect((await read(friendToken)).find((m) => m.id === own.id)).toMatchObject({
    deletedForEveryone: true,
  });
  expect(
    (await read(destinationToken, targetEndpoint)).filter((m) => m.body === revised),
  ).toHaveLength(1);
});
