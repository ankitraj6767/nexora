import { test, expect, type Page } from '@playwright/test';
import { API_URL, createAccount, enrolTotp, grantRole, signIn } from './helpers/staff';

const path = '/api/v1/moderation/wellbeing/opt-outs';
async function moderator(prefix: string) {
  const { account, accessToken } = await createAccount(prefix);
  await enrolTotp(account, accessToken);
  grantRole(account, 'MODERATOR');
  return account;
}

async function ownPreferences(page: Page, expectedActor: string): Promise<unknown> {
  const cookies = await page.context().cookies();
  const token = cookies.find((cookie) => cookie.name === 'nxs_at')?.value;
  const device = cookies.find((cookie) => cookie.name === 'nx_did')?.value;
  if (!token || !device) throw new Error('Synthetic bound console session missing');
  const headers = {
    'X-Nexora-Platform': 'web',
    'X-Nexora-App-Version': '0.1.0',
    'X-Nexora-Device-Id': device,
    Authorization: `Bearer ${token}`,
  };
  const self = await fetch(`${API_URL}/api/v1/users/me`, { headers, redirect: 'error' });
  expect(self.status).toBe(200);
  expect(await self.json()).toMatchObject({ userId: expectedActor, isSelf: true });
  const response = await fetch(`${API_URL}${path}`, { headers, redirect: 'error' });
  expect(response.status).toBe(200);
  return response.json() as Promise<unknown>;
}

test('a reviewer can opt out privately, confirm removal and another reviewer sees only their own preferences', async ({
  page,
  browser,
}) => {
  // Two independent real TOTP sign-ins may each require a fresh 30-second interval.
  test.setTimeout(180_000);
  const actor = await moderator('wellbeingown');
  const other = await moderator('wellbeingother');
  await signIn(page, actor);
  await page.getByRole('link', { name: 'My wellbeing' }).click();
  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: 'My wellbeing' })).toBeVisible();
  expect(await ownPreferences(page, actor.userId)).toEqual([]);
  await main.getByRole('button', { name: 'Opt out of Graphic violence' }).click();
  await expect(main.getByRole('status').filter({ hasText: 'Opt-out confirmed.' })).toBeVisible();
  await expect(main.getByText('Opted out indefinitely', { exact: true })).toBeVisible();
  expect(await ownPreferences(page, actor.userId)).toEqual([
    {
      category: 'GRAPHIC_VIOLENCE',
      preferenceId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      ),
      expiresAt: null,
    },
  ]);

  const otherContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const otherPage = await otherContext.newPage();
    await signIn(otherPage, other);
    await otherPage.getByRole('link', { name: 'My wellbeing' }).click();
    await expect(
      otherPage.locator('main').getByRole('button', { name: 'Opt out of Graphic violence' }),
    ).toBeVisible();
    expect(await ownPreferences(otherPage, other.userId)).toEqual([]);
  } finally {
    await otherContext.close();
  }

  expect(await ownPreferences(page, actor.userId)).toHaveLength(1);
  await main.getByRole('button', { name: 'Remove Graphic violence opt-out' }).click();
  const confirmation = main.getByRole('dialog', { name: 'Allow Graphic violence reviews again?' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  expect(await ownPreferences(page, actor.userId)).toHaveLength(1);
  await main.getByRole('button', { name: 'Remove Graphic violence opt-out' }).click();
  await confirmation.getByRole('button', { name: 'Remove opt-out', exact: true }).click();
  await expect(main.getByRole('status').filter({ hasText: 'Opt-out removed.' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Opt out of Graphic violence' })).toBeVisible();
  expect(await ownPreferences(page, actor.userId)).toEqual([]);
});
