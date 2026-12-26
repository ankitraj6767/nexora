import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';
type Choice = { interests: { key: string }[] };
const keys = (choice: Choice) => choice.interests.map((row) => row.key).sort();

test('own interest settings save exact selection and keep persisted choices on reload', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2einterest');
  const token = await tokenFor(account);
  await apiAs(token, 'PUT', '/api/v1/users/me/interests', { keys: [] });
  await signIn(page, account);
  await page.goto('/settings/interests');
  const main = page.getByRole('main');
  const music = main.getByRole('button', { name: 'Music', exact: true });
  const cricket = main.getByRole('button', { name: 'Cricket', exact: true });
  await expect(music).toHaveAttribute('aria-pressed', 'false');
  await music.click();
  await cricket.click();
  await main.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(main.getByText('Saved.', { exact: true })).toBeVisible();
  expect(keys(await apiAs<Choice>(token, 'GET', '/api/v1/users/me/interests'))).toEqual([
    'cricket',
    'music',
  ]);
  await page.reload();
  await expect(music).toHaveAttribute('aria-pressed', 'true');
  await expect(cricket).toHaveAttribute('aria-pressed', 'true');
});

test('stale full interest draft retires and never overwrites a later own selection', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2eintereststale');
  const token = await tokenFor(account);
  await apiAs(token, 'PUT', '/api/v1/users/me/interests', { keys: ['music'] });
  await signIn(page, account);
  await page.goto('/settings/interests');
  const main = page.getByRole('main');
  const music = main.getByRole('button', { name: 'Music', exact: true });
  await expect(music).toHaveAttribute('aria-pressed', 'true');
  await apiAs(token, 'PUT', '/api/v1/users/me/interests', { keys: ['cricket'] });
  await music.click();
  await main.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(main.getByRole('link', { name: 'Review selection' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect(keys(await apiAs<Choice>(token, 'GET', '/api/v1/users/me/interests'))).toEqual([
    'cricket',
  ]);
  await main.getByRole('link', { name: 'Review selection' }).click();
  await expect(main.getByRole('button', { name: 'Cricket', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(music).toHaveAttribute('aria-pressed', 'false');
});

test('explicit guide interest skip keeps existing choice and records canonical step8', async ({
  page,
}) => {
  const account = await createVerifiedAccount('e2einterestskip');
  const token = await tokenFor(account);
  await apiAs(token, 'PUT', '/api/v1/users/me/interests', { keys: ['music'] });
  await signIn(page, account);
  await page.goto('/onboarding/interests');
  const main = page.locator('main#main');
  await expect(main.getByRole('button', { name: 'Music', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await main.getByRole('button', { name: 'Skip for now', exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding\/people$/);
  expect(keys(await apiAs<Choice>(token, 'GET', '/api/v1/users/me/interests'))).toEqual(['music']);
  const guide = await apiAs<{ completedSteps: number[]; skippedSteps: number[] }>(
    token,
    'GET',
    '/api/v1/users/me/onboarding',
  );
  expect([...guide.completedSteps, ...guide.skippedSteps]).toContain(8);
});
