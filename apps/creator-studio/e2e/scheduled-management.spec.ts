import { expect, test } from '@playwright/test';
import { call, createCreator, signIn } from './helpers/creator';

/** A real scheduled management flow: exact accepted receipt then explicit list refresh. */
test('moves and publishes the same private scheduled post with authoritative UI receipts', async ({
  page,
}) => {
  const creator = await createCreator('stmove');
  const body = 'Synthetic private scheduled management post';
  const initial = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const seeded = await call('/api/v1/posts', {
    method: 'POST',
    token: creator.accessToken,
    body: { body, audience: 'PRIVATE', scheduledFor: initial },
  });
  expect(seeded.status).toBe(201);
  const { id } = seeded.json as { id: string };
  await signIn(page, creator);
  await page.goto('/content/scheduled');
  const row = page.getByRole('listitem').filter({ hasText: body });
  await expect(row).toBeVisible();
  const expected = await page.evaluate(() => {
    const target = new Date(Date.now() + 120 * 60 * 1000);
    target.setSeconds(0, 0);
    const pad = (n: number) => String(n).padStart(2, '0');
    const local =
      `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}` +
      `T${pad(target.getHours())}:${pad(target.getMinutes())}`;
    return { local, instant: target.toISOString() };
  });
  await row.getByLabel('Publish at (your local time)').fill(expected.local);
  await row.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(row.getByRole('status')).toHaveText('Moved.');
  await expect(row.locator('time')).toHaveAttribute('dateTime', expected.instant);

  const moved = await call(`/api/v1/posts/${id}`, { token: creator.accessToken });
  expect(moved.status).toBe(200);
  expect(moved.json).toMatchObject({
    id,
    authorId: creator.userId,
    audience: 'PRIVATE',
    state: 'SCHEDULED',
  });
  expect(new Date((moved.json as { scheduledFor: string }).scheduledFor).toISOString()).toBe(
    expected.instant,
  );

  await row.getByRole('button', { name: 'Publish now', exact: true }).click();
  await row.getByRole('group').getByRole('button', { name: 'Publish now', exact: true }).click();
  await expect(row.getByRole('status')).toHaveText('Published to the selected audience.');
  await expect(row.getByText('Published', { exact: true })).toBeVisible();
  await expect(row.locator('time')).toHaveCount(0);

  const published = await call(`/api/v1/posts/${id}`, { token: creator.accessToken });
  expect(published.status).toBe(200);
  expect(published.json).toMatchObject({
    id,
    authorId: creator.userId,
    audience: 'PRIVATE',
    state: 'PUBLISHED',
  });
  expect((published.json as { scheduledFor?: string }).scheduledFor == null).toBe(true);

  await row.getByRole('button', { name: 'Refresh scheduled list' }).click();
  await expect(page.getByRole('heading', { name: 'Nothing scheduled' })).toBeVisible();
  await expect(row).toHaveCount(0);
});
