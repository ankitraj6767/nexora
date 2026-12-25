import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Notice = { id: string; category: string; targetId?: string };
test('private community invite notification opens the owning invitations tray, without exposing its private target', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Requires isolated synthetic API fixture',
  );
  const owner = await createVerifiedAccount('noticecommunityowner');
  const recipient = await createVerifiedAccount('noticecommunityrecipient');
  await befriend(owner, recipient);
  const ownerToken = await tokenFor(owner);
  const recipientToken = await tokenFor(recipient);
  const recipientId = await userIdFor(recipientToken);
  const slug = `private-${recipient.handle}`;
  const name = `Private community fixture ${Date.now()}`;
  const community = await apiAs<{ id: string; slug: string }>(
    ownerToken,
    'POST',
    '/api/v1/communities',
    {
      slug,
      name,
      visibility: 'PRIVATE',
      approvalRequired: false,
      postApprovalRequired: false,
    },
  );
  await signIn(page, recipient);
  await page.goto('/communities');
  const main = page.getByRole('main');
  const link = main.getByRole('link', { name: /Invitations and requests/ });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/communities\/invites$/);
  await expect(main.getByText('No invitations waiting.')).toBeVisible();

  await apiAs(ownerToken, 'POST', `/api/v1/communities/${community.id}/invites`, {
    userId: recipientId,
  });
  const notice = await eventually(
    async () =>
      (
        await apiAs<Notice[]>(recipientToken, 'GET', '/api/v1/notifications?limit=30&tab=REQUESTS')
      ).find((row) => row.category === 'COMMUNITY_INVITE' && row.targetId === community.id),
    { timeoutMs: 30_000 },
  );
  const denied = await fetch(`${API_URL}/api/v1/communities/${community.id}`, {
    headers: {
      Authorization: `Bearer ${recipientToken}`,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
  });
  expect(denied.status).toBe(404);
  await denied.body?.cancel();
  await page.goto('/notifications?tab=requests');
  const row = main.locator(`li[data-track-id="${notice.id}"]`);
  await expect(
    row.getByText(`${owner.displayName} invited you to a community`, { exact: true }),
  ).toBeVisible();
  await expect(row.getByText(name, { exact: true })).toHaveCount(0);
  const review = row.getByRole('link', { name: 'Review', exact: true });
  await expect(review).toHaveAttribute('href', '/communities/invites');
  await expect(review).toHaveAttribute('aria-describedby', `notification-description-${notice.id}`);
  await review.click();
  await expect(page).toHaveURL(/\/communities\/invites$/);
  const invite = main.getByRole('listitem').filter({ hasText: name });
  await expect(invite.getByText(name, { exact: true })).toBeVisible();
  await expect(invite.locator(`a[href="/c/${community.slug}"]`)).toHaveCount(0);
  await invite.getByRole('button', { name: 'Accept and join', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${community.slug}$`));
  expect(
    await apiAs<{ viewerRole: string }>(
      recipientToken,
      'GET',
      `/api/v1/communities/${community.id}`,
    ),
  ).toMatchObject({ viewerRole: 'MEMBER' });
});
