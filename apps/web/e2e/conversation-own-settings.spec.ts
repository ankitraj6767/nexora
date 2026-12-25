import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Settings = {
  id: string;
  muted: boolean;
  mutedUntil?: string | null;
  notificationLevel: string;
};

test('finite mute and keyboard notification changes apply only to the signed-in participant', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses only disposable local API accounts',
  );
  test.slow();
  const owner = await createVerifiedAccount('settingsowner');
  const friend = await createVerifiedAccount('settingsfriend');
  await befriend(owner, friend);
  const ownerToken = await tokenFor(owner);
  const friendToken = await tokenFor(friend);
  const friendId = await userIdFor(friendToken);
  const chat = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/conversations/direct', {
    userId: friendId,
  });
  const endpoint = '/api/v1/conversations/' + chat.id;
  const read = (token: string) => apiAs<Settings>(token, 'GET', endpoint);
  await signIn(page, owner);
  await page.goto('/messages/' + chat.id + '/details');
  const settings = page
    .locator('main#main')
    .getByRole('region', { name: 'Your settings', exact: true });
  const mute = settings.getByRole('button', { name: 'Mute', exact: true });
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await mute.click();
  await expect(settings.getByRole('group', { name: 'Mute for', exact: true })).toBeVisible();
  expect((await read(ownerToken)).muted).toBe(false);
  const before = Date.now();
  await settings.getByRole('button', { name: '1 hour', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Unmute', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const muted = await read(ownerToken);
  expect(muted.muted).toBe(true);
  expect(muted.mutedUntil).toBeTruthy();
  expect(Date.parse(muted.mutedUntil!)).toBeGreaterThanOrEqual(before + 59 * 60000);
  expect(Date.parse(muted.mutedUntil!)).toBeLessThan(Date.now() + 61 * 60000);
  await expect(settings.locator('time[datetime]')).toHaveAttribute('datetime', muted.mutedUntil!);

  const radios = settings
    .getByRole('radiogroup', { name: 'Notification level', exact: true })
    .getByRole('radio');
  await expect(radios.first()).toHaveAttribute('aria-checked', 'true');
  await radios.first().focus();
  await radios.first().press('ArrowRight');
  await expect(radios.nth(1)).toBeFocused();
  await expect(radios.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(radios.first()).toHaveAttribute('aria-checked', 'false');
  expect((await read(ownerToken)).notificationLevel).toBe('MENTIONS');
  expect(await read(friendToken)).toMatchObject({ muted: false, notificationLevel: 'ALL' });

  await page.reload();
  await expect(radios.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(settings.getByRole('button', { name: 'Unmute', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await settings.getByRole('button', { name: 'Unmute', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Mute', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  const unmuted = await read(ownerToken);
  expect(unmuted.muted).toBe(false);
  expect(unmuted.mutedUntil ?? null).toBeNull();
  expect(unmuted.notificationLevel).toBe('MENTIONS');
  expect(await read(friendToken)).toMatchObject({ muted: false, notificationLevel: 'ALL' });
});
