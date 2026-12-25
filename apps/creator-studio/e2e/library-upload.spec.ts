import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';
import { gradientPng } from './helpers/png';

test('creator uploads a real file directly to their unattached private library', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const account = await createCreator('stupload');
  const outsider = await createAccount('stupobs');
  await signIn(page, account);
  await page.goto('/library');
  const uploader = page.getByRole('region', { name: 'Upload to media library' });
  const before = await call('/api/v1/posts/mine?limit=30', { token: account.accessToken });
  expect(before.status).toBe(200);
  await uploader.getByLabel('Choose a file').setInputFiles({
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: gradientPng(320, 240),
  });
  await uploader.getByRole('button', { name: 'Upload to library', exact: true }).click();
  await expect(uploader.getByRole('status')).toContainText(
    /Uploaded\. Processing|Ready to use in a post/,
  );
  const row = await call('/api/v1/media/mine?limit=24', { token: account.accessToken });
  expect(row.status).toBe(200);
  const items = (
    row.json as { items: { media: { id: string; status: string }; attachedToType?: string }[] }
  ).items;
  expect(items).toHaveLength(1);
  const uploaded = items[0]!;
  expect(uploaded.attachedToType ?? null).toBeNull();
  await expect
    .poll(
      async () => {
        const result = await call(`/api/v1/media/${uploaded.media.id}`, {
          token: account.accessToken,
        });
        return result.status === 200 ? (result.json as { status: string }).status : result.status;
      },
      { timeout: 60_000 },
    )
    .toBe('READY');
  if (await uploader.getByRole('button', { name: 'Check upload status' }).isVisible()) {
    await uploader.getByRole('button', { name: 'Check upload status' }).click();
  }
  await expect(uploader.getByRole('status')).toHaveText(
    'Ready to use in a post. Nothing has been published.',
  );
  const denied = await call(`/api/v1/media/${uploaded.media.id}`, { token: outsider.accessToken });
  expect(denied.status).toBe(404);
  const after = await call('/api/v1/posts/mine?limit=30', { token: account.accessToken });
  expect(after.status).toBe(200);
  expect(after.json).toEqual(before.json);
  await uploader.getByRole('button', { name: 'Refresh library' }).click();
  await expect(page.getByText('Not used anywhere', { exact: true })).toBeVisible();
});
