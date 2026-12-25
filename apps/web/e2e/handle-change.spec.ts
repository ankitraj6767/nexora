import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

test('signed-in profile owner checks and changes a handle once, then sees the cooldown', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2ehandle');
  await signIn(page, account);
  await page.goto('/settings/profile');
  const editor = page.getByRole('region', { name: 'Change your handle' });
  const field = editor.getByRole('textbox', { name: 'New handle' });
  const check = editor.getByRole('button', { name: 'Check availability' });
  const save = editor.getByRole('button', { name: 'Change handle' });
  const wanted = `${account.handle.slice(0, 20)}x`;
  await expect(save).toBeDisabled();
  await expect(async () => {
    await field.fill('');
    await field.fill(wanted);
    await expect(check).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await check.click();
  await expect(editor.getByRole('status')).toContainText('This handle is available.');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(editor.getByText(`Current handle: @${wanted}`, { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();

  await page.reload();
  await expect(editor.getByText(`Current handle: @${wanted}`, { exact: true })).toBeVisible();
  await expect(async () => {
    await field.fill('');
    await field.fill(`${account.handle.slice(0, 20)}y`);
    await expect(check).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await check.click();
  await expect(editor.getByRole('status')).toContainText('You can change your handle again on');
  await expect(save).toBeDisabled();
});
