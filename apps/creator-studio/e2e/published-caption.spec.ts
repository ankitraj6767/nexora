import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

test('creator edits an own private published caption and independently confirms the unchanged audience', async ({
  page,
}) => {
  const creator = await createCreator('stpedit');
  const outsider = await createAccount('stpeditobs');
  const before = 'Synthetic published private caption';
  const after = 'Synthetic edited private caption';
  const seeded = await call('/api/v1/posts', {
    method: 'POST',
    token: creator.accessToken,
    body: { body: before, audience: 'PRIVATE' },
  });
  expect(seeded.status).toBe(201);
  const { id } = seeded.json as { id: string };
  expect((await call('/api/v1/posts/' + id, { token: outsider.accessToken })).status).toBe(404);
  await signIn(page, creator);
  await page.goto('/content/' + id);
  await page.getByRole('button', { name: 'Edit caption', exact: true }).click();
  await page.getByRole('textbox', { name: 'Published caption', exact: true }).fill(after);
  await page.getByRole('button', { name: 'Save caption', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Caption saved.' })).toBeVisible();
  await expect(page.getByText(after, { exact: true })).toBeVisible();
  const confirmed = await call('/api/v1/posts/' + id, { token: creator.accessToken });
  expect(confirmed.status).toBe(200);
  expect(confirmed.json).toMatchObject({
    id,
    authorId: creator.userId,
    body: after,
    audience: 'PRIVATE',
    state: 'PUBLISHED',
    media: [],
  });
  expect((confirmed.json as { editedAt?: string }).editedAt).toBeTruthy();
  expect((await call('/api/v1/posts/' + id, { token: outsider.accessToken })).status).toBe(404);
});
