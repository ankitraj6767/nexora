import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

test('creates an own private draft, edits, explicitly publishes and withdraws it, refuses overflow and requests verification', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const creator = await createCreator('stpage');
  const outsider = await createAccount('stpgobs');
  const slug = `pg-${creator.handle.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  await signIn(page, creator);
  await page.goto('/pages/new');
  await page.getByLabel('Page name').fill('Synthetic creator page');
  await page.getByLabel('Address').fill(slug);
  await page.getByLabel('Category').fill('Creator');
  await page.getByLabel('Description').fill('Original draft');
  await page.getByRole('button', { name: 'Create page' }).click();
  await expect(page.getByRole('status')).toHaveText('Draft page created.');
  const draft = await call(`/api/v1/pages/by-slug/${slug}`, { token: creator.accessToken });
  expect(draft.status).toBe(200);
  expect(draft.json).toMatchObject({
    ownerUserId: creator.userId,
    slug,
    state: 'DRAFT',
    name: 'Synthetic creator page',
  });
  const id = (draft.json as { id: string }).id;
  expect((await call(`/api/v1/pages/${id}`, { token: outsider.accessToken })).status).toBe(404);
  await page.getByRole('link', { name: 'Open draft page' }).click();
  await page.getByLabel('Description').fill('Revised draft');
  await page.getByLabel('Contact email').fill('fixture@example.test');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Page details saved.' })).toBeVisible();
  const edited = await call(`/api/v1/pages/${id}`, { token: creator.accessToken });
  expect(edited.status).toBe(200);
  expect(edited.json).toMatchObject({
    id,
    state: 'DRAFT',
    description: 'Revised draft',
    contactEmail: 'fixture@example.test',
  });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  expect((await call(`/api/v1/pages/${id}`, { token: outsider.accessToken })).status).toBe(404);
  await page.getByRole('button', { name: 'Confirm publish' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Page published.' })).toBeVisible();
  const visible = await call(`/api/v1/pages/${id}`, { token: outsider.accessToken });
  expect(visible.status).toBe(200);
  expect(visible.json).toMatchObject({ id, state: 'PUBLISHED' });
  await page.getByRole('button', { name: 'Refresh page', exact: true }).click();
  const evidence = page.getByLabel('Supporting evidence');
  await evidence.fill(Array.from({ length: 11 }, (_, i) => `reference ${i}`).join('\n'));
  await page.getByRole('button', { name: 'Request verification' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'No request was sent' })).toContainText(
    'No request was sent',
  );
  const empty = await call(`/api/v1/pages/${id}/verification`, { token: creator.accessToken });
  expect(empty.status).toBe(200);
  expect(empty.json).toEqual([]);
  await evidence.fill('Synthetic reference one\nSynthetic reference two');
  await page.getByRole('button', { name: 'Request verification' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Verification request submitted.' }),
  ).toBeVisible();
  const history = await call(`/api/v1/pages/${id}/verification`, { token: creator.accessToken });
  expect(history.status).toBe(200);
  expect(history.json).toHaveLength(1);
  expect((history.json as unknown[])[0]).toMatchObject({
    pageId: id,
    requestedBy: creator.userId,
    state: 'PENDING',
  });
  await page.getByRole('button', { name: 'Unpublish', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm unpublish' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Page unpublished.' })).toBeVisible();
  expect((await call(`/api/v1/pages/${id}`, { token: outsider.accessToken })).status).toBe(404);
});
