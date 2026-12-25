import { expect, test } from '@playwright/test';
import { call, createCreator, signIn } from './helpers/creator';
import { gradientPng } from './helpers/png';

test('replaces an existing avatar only after the new exact image is ready and explicitly selected', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const creator = await createCreator('stavatar');
  await signIn(page, creator);
  await page.goto('/profile');
  const slot = page.getByRole('region', { name: 'Profile photo' });
  async function newAsset(name: string) {
    await slot
      .getByLabel('Choose a new profile photo')
      .setInputFiles({ name, mimeType: 'image/png', buffer: gradientPng(320, 240) });
    await expect(slot.getByRole('status')).toContainText(/Uploaded, processing|New image ready/);
    const library = await call('/api/v1/media/mine?limit=24', { token: creator.accessToken });
    expect(library.status).toBe(200);
    const row = (
      library.json as { items: { media: { id: string }; attachedToType?: string }[] }
    ).items.find((item) => item.attachedToType == null);
    expect(row).toBeDefined();
    const id = row!.media.id;
    await expect
      .poll(
        async () => {
          const read = await call(`/api/v1/media/${id}`, { token: creator.accessToken });
          return read.status === 200 ? (read.json as { status: string }).status : read.status;
        },
        { timeout: 60_000 },
      )
      .toBe('READY');
    const check = slot.getByRole('button', { name: 'Check image readiness' });
    if (await check.isVisible()) await check.click();
    await expect(slot.getByRole('status')).toHaveText(/New image ready/);
    return id;
  }
  const initial = await newAsset('initial.png');
  const before = await call('/api/v1/users/me', { token: creator.accessToken });
  expect((before.json as { avatarMediaId?: string }).avatarMediaId ?? null).toBeNull();
  await slot.getByRole('button', { name: 'Use this image' }).click();
  await expect(slot.getByRole('status')).toHaveText('Profile photo updated.');
  const first = await call('/api/v1/users/me', { token: creator.accessToken });
  expect(first.status).toBe(200);
  expect(first.json).toMatchObject({ userId: creator.userId, avatarMediaId: initial });
  const replacement = await newAsset('replacement.png');
  expect(replacement).not.toBe(initial);
  const stillOld = await call('/api/v1/users/me', { token: creator.accessToken });
  expect(stillOld.status).toBe(200);
  expect(stillOld.json).toMatchObject({ avatarMediaId: initial });
  await slot.getByRole('button', { name: 'Use this image' }).click();
  await expect(slot.getByRole('status')).toHaveText('Profile photo updated.');
  const changed = await call('/api/v1/users/me', { token: creator.accessToken });
  expect(changed.status).toBe(200);
  expect(changed.json).toMatchObject({
    userId: creator.userId,
    avatarMediaId: replacement,
    avatar: { id: replacement, status: 'READY' },
  });
  expect((changed.json as { coverMediaId?: string }).coverMediaId ?? null).toBeNull();
  await slot.getByRole('button', { name: 'Remove', exact: true }).click();
  await slot.getByRole('button', { name: 'Confirm remove' }).click();
  await expect(slot.getByRole('status')).toHaveText('Profile photo removed.');
  const cleared = await call('/api/v1/users/me', { token: creator.accessToken });
  expect(cleared.status).toBe(200);
  expect((cleared.json as { avatarMediaId?: string }).avatarMediaId ?? null).toBeNull();
});
