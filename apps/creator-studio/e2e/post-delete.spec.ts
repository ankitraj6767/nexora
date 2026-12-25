import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

test('confirms permanent deletion of exact own private post and retains unrelated post', async ({
  page,
}) => {
  const creator = await createCreator('stdel');
  const outsider = await createAccount('stdelobs');
  const first = 'Synthetic private post to delete';
  const second = 'Synthetic unrelated private post';
  const created = await call('/api/v1/posts', {
    method: 'POST',
    token: creator.accessToken,
    body: { body: first, audience: 'PRIVATE' },
  });
  const retained = await call('/api/v1/posts', {
    method: 'POST',
    token: creator.accessToken,
    body: { body: second, audience: 'PRIVATE' },
  });
  expect(created.status).toBe(201);
  expect(retained.status).toBe(201);
  const { id } = created.json as { id: string },
    keep = (retained.json as { id: string }).id;
  await signIn(page, creator);
  await page.goto('/content');
  const row = page.getByRole('article').filter({ hasText: first });
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row.getByText('Delete this post permanently?')).toBeVisible();
  await row.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await call(`/api/v1/posts/${id}`, { token: creator.accessToken })).status).toBe(200);
  expect((await call(`/api/v1/posts/${id}`, { token: outsider.accessToken })).status).toBe(404);
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Deleted' })).toBeVisible();
  await expect(page.getByText(first, { exact: true })).toHaveCount(0);
  expect((await call(`/api/v1/posts/${id}`, { token: creator.accessToken })).status).toBe(404);
  expect((await call(`/api/v1/posts/${keep}`, { token: creator.accessToken })).status).toBe(200);
  await page.getByRole('button', { name: 'Refresh posts' }).click();
  await expect(page.getByText(second, { exact: true })).toBeVisible();
  await expect(page.getByText(first, { exact: true })).toHaveCount(0);
});
