import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

test('creator archives and restores only an own private post without changing its audience', async ({
  page,
}) => {
  const actor = await createCreator('starchive');
  const outsider = await createAccount('starchiveobs');
  const body = 'Synthetic private archive round trip';
  const seeded = await call('/api/v1/posts', {
    method: 'POST',
    token: actor.accessToken,
    body: { body, audience: 'PRIVATE' },
  });
  expect(seeded.status).toBe(201);
  const { id } = seeded.json as { id: string };
  await signIn(page, actor);
  await page.goto('/content');
  const row = page.getByRole('article').filter({ hasText: body });
  await row.getByRole('button', { name: 'Archive', exact: true }).click();
  await row.getByRole('button', { name: 'Confirm archive', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Post is archived.' })).toBeVisible();
  const archived = await call('/api/v1/posts/' + id, { token: actor.accessToken });
  expect(archived.status).toBe(200);
  expect(archived.json).toMatchObject({
    id,
    body,
    audience: 'PRIVATE',
    state: 'PUBLISHED',
    media: [],
  });
  expect((archived.json as { archivedAt?: string }).archivedAt).toBeTruthy();
  expect((await call('/api/v1/posts/' + id, { token: outsider.accessToken })).status).toBe(404);
  await page.getByRole('link', { name: 'View archived posts', exact: true }).click();
  const archivedRow = page.getByRole('listitem').filter({ hasText: body });
  await archivedRow.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(
    archivedRow.getByText('Restore this post to its existing audience (Only me)?'),
  ).toBeVisible();
  await archivedRow.getByRole('button', { name: 'Confirm restore', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Post is restored.' })).toBeVisible();
  const restored = await call('/api/v1/posts/' + id, { token: actor.accessToken });
  expect(restored.status).toBe(200);
  expect(restored.json).toMatchObject({
    id,
    body,
    audience: 'PRIVATE',
    state: 'PUBLISHED',
    media: [],
  });
  expect((restored.json as { archivedAt?: string | null }).archivedAt ?? null).toBeNull();
  expect((await call('/api/v1/posts/' + id, { token: outsider.accessToken })).status).toBe(404);
});
