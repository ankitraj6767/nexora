import { expect, test } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';

test('resumed onboarding preserves existing profile and unrelated fields, while an intentional clear is persisted', async ({
  page,
}) => {
  test.slow();
  const owner = await createVerifiedAccount('onboardexisting');
  const token = await tokenFor(owner);
  type Profile = {
    bio?: string;
    pronouns?: string;
    locationText?: string;
    workplace?: string;
    education?: string;
  };
  const initial = {
    bio: 'Existing biography',
    pronouns: 'they/them',
    locationText: 'Pune',
    workplace: 'Existing workplace',
    education: 'Existing education',
  };
  await apiAs<Profile>(token, 'PATCH', '/api/v1/users/me/profile', initial);
  await signIn(page, owner);
  await page.goto('/onboarding/profile');
  // React may briefly stream a duplicate form in a hidden Suspense buffer. The real
  // settings are the committed main, and there must be exactly one visible field for each.
  const main = page.locator('main#main');
  await expect(main).toHaveCount(1);
  await expect(main).toBeVisible();
  const bio = main.locator('#bio');
  const pronouns = main.locator('#pronouns');
  const location = main.locator('#locationText');
  for (const [selector, field, value] of [
    ['#bio', bio, initial.bio],
    ['#pronouns', pronouns, initial.pronouns],
    ['#locationText', location, initial.locationText],
  ] as const) {
    await expect(field).toHaveCount(1);
    await expect(field).toBeVisible();
    await expect(page.locator(selector).filter({ visible: true })).toHaveCount(1);
    await expect(field).toHaveValue(value);
  }
  // A separate web/native client changes an untouched field after the form was rendered.
  await apiAs<Profile>(token, 'PATCH', '/api/v1/users/me/profile', { locationText: 'Delhi' });
  await bio.clear();
  await expect(bio).toHaveValue('');
  const save = main.getByRole('button', { name: 'Save and continue', exact: true });
  await expect(save).toHaveCount(1);
  await expect(save).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save and continue', exact: true }).filter({ visible: true }),
  ).toHaveCount(1);
  await save.click();
  await expect(page).toHaveURL(/\/onboarding\/photo$/);
  const after = await apiAs<Profile>(token, 'GET', '/api/v1/users/me');
  expect(after.bio ?? '').toBe('');
  expect(after).toMatchObject({
    pronouns: initial.pronouns,
    locationText: 'Delhi',
    workplace: initial.workplace,
    education: initial.education,
  });
});
