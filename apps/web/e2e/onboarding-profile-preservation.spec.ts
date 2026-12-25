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
  await expect(page.locator('#bio')).toHaveValue(initial.bio);
  await expect(page.locator('#pronouns')).toHaveValue(initial.pronouns);
  await expect(page.locator('#locationText')).toHaveValue(initial.locationText);
  // A separate web/native client changes an untouched field after the form was rendered.
  await apiAs<Profile>(token, 'PATCH', '/api/v1/users/me/profile', { locationText: 'Delhi' });
  await page.locator('#bio').clear();
  await page.getByRole('button', { name: 'Save and continue', exact: true }).click();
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
