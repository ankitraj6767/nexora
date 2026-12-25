import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

test('edits the exact private scheduled caption without changing audience or publication time', async ({
  page,
}) => {
  const owner = await createCreator('stcaption');
  const outsider = await createAccount('stcapobs');
  const initial = 'Synthetic original scheduled caption';
  const changed = 'Synthetic revised scheduled caption';
  const scheduledFor = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const seeded = await call('/api/v1/posts', {
    method: 'POST',
    token: owner.accessToken,
    body: { body: initial, audience: 'PRIVATE', scheduledFor },
  });
  expect(seeded.status).toBe(201);
  const { id } = seeded.json as { id: string };
  await signIn(page, owner);
  await page.goto('/content/scheduled');
  const row = page.getByRole('list', { name: 'Scheduled posts' }).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(initial);
  await row.getByRole('button', { name: 'Edit caption' }).click();
  const editor = row.getByRole('region', { name: 'Edit scheduled caption' });
  await expect(editor.getByLabel('Scheduled caption')).toHaveValue(initial);
  await editor.getByLabel('Scheduled caption').fill(changed);
  await editor.getByRole('button', { name: 'Save caption' }).click();
  await expect(editor.getByRole('status')).toHaveText(
    'Caption saved. The post is still scheduled.',
  );
  const current = await call(`/api/v1/posts/${id}`, { token: owner.accessToken });
  expect(current.status).toBe(200);
  expect(current.json).toMatchObject({
    id,
    authorId: owner.userId,
    body: changed,
    audience: 'PRIVATE',
    state: 'SCHEDULED',
  });
  expect(new Date((current.json as { scheduledFor: string }).scheduledFor).toISOString()).toBe(
    scheduledFor,
  );
  expect((current.json as { media?: unknown[] }).media ?? []).toEqual(
    (seeded.json as { media?: unknown[] }).media ?? [],
  );
  expect((await call(`/api/v1/posts/${id}`, { token: outsider.accessToken })).status).toBe(404);
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: changed })).toBeVisible();
});
