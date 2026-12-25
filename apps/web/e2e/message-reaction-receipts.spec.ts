import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Reaction = { total: number; ownReaction?: string | null; breakdown: Record<string, number> };
test('message reaction confirms switch and removal while preserving the other participant count', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses disposable local API accounts',
  );
  test.slow();
  const sender = await createVerifiedAccount('reactionowner');
  const friend = await createVerifiedAccount('reactionfriend');
  await befriend(sender, friend);
  const senderToken = await tokenFor(sender),
    friendToken = await tokenFor(friend);
  const chat = await apiAs<{ id: string }>(senderToken, 'POST', '/api/v1/conversations/direct', {
    userId: await userIdFor(friendToken),
  });
  const text = 'Reaction confirmation ' + Date.now();
  const sent = await apiAs<{ message: { id: string } }>(
    senderToken,
    'POST',
    '/api/v1/conversations/' + chat.id + '/messages',
    { body: text },
  );
  const endpoint = '/api/v1/reactions/MESSAGE/' + sent.message.id;
  await apiAs<Reaction>(friendToken, 'PUT', endpoint, { reactionType: 'SUPPORT' });
  const read = (token: string) => apiAs<Reaction>(token, 'GET', endpoint);
  await signIn(page, sender);
  await page.goto('/messages/' + chat.id);
  const row = page
    .locator('main#main')
    .getByRole('listitem')
    .filter({ has: page.getByText(text, { exact: true }) });
  await expect(row).toBeVisible();
  const trigger = row.getByRole('button', { name: 'React to message', exact: true });
  if ((page.viewportSize()?.width ?? 1000) < 640) await expect(trigger).toHaveCSS('opacity', '1');
  await expect(row.getByText(/1 reaction/)).toBeVisible();
  await trigger.click();
  const picker = row.getByRole('group', { name: 'Reactions', exact: true });
  await expect(picker).toBeVisible();
  const like = picker.getByRole('button', { name: 'Like', exact: true });
  const love = picker.getByRole('button', { name: 'Love', exact: true });
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  await like.click();
  await expect(row.getByText(/2 reactions/)).toBeVisible();
  expect(await read(senderToken)).toMatchObject({
    total: 2,
    ownReaction: 'LIKE',
    breakdown: { LIKE: 1, SUPPORT: 1 },
  });
  await trigger.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await love.click();
  await expect(row.getByText(/including yours \(Love\)/)).toBeAttached();
  expect(await read(senderToken)).toMatchObject({
    total: 2,
    ownReaction: 'LOVE',
    breakdown: { LOVE: 1, SUPPORT: 1 },
  });
  await trigger.click();
  await expect(love).toHaveAttribute('aria-pressed', 'true');
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  await love.click();
  await expect(row.getByText(/1 reaction/)).toBeVisible();
  const own = await read(senderToken);
  expect(own.ownReaction ?? null).toBeNull();
  expect(own.breakdown).toEqual({ SUPPORT: 1 });
  expect(await read(friendToken)).toMatchObject({ total: 1, ownReaction: 'SUPPORT' });
  await page.reload();
  await expect(row.getByText(/1 reaction/)).toBeVisible();
  await trigger.click();
  await expect(love).toHaveAttribute('aria-pressed', 'false');
});
