import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type RequestThread = {
  id: string;
  request: { requestId: string; state: string; incoming: boolean };
};

for (const terminal of ['accept', 'decline'] as const) {
  test(
    'stale opposite message request decision reconciles the owned tray after ' + terminal,
    async ({ page }) => {
      test.skip(
        Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
          !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
        'Uses only disposable local API accounts',
      );
      test.slow();
      const sender = await createVerifiedAccount('requestsender');
      const owner = await createVerifiedAccount('requestowner');
      const senderToken = await tokenFor(sender);
      const ownerToken = await tokenFor(owner);
      const ownerId = await userIdFor(ownerToken);
      const chat = await apiAs<{ id: string }>(
        senderToken,
        'POST',
        '/api/v1/conversations/direct',
        { userId: ownerId },
      );
      const probe = 'Decision conflict witness ' + chat.id;
      await apiAs(senderToken, 'POST', `/api/v1/conversations/${chat.id}/messages`, {
        body: probe,
      });
      const requests = () => apiAs<RequestThread[]>(ownerToken, 'GET', '/api/v1/message-requests');
      const incoming = (await requests()).find((row) => row.id === chat.id);
      expect(incoming?.request.state).toBe('PENDING');
      const requestId = incoming!.request.requestId;
      await signIn(page, owner);
      await page.goto('/messages/requests');
      const main = page.locator('main#main');
      const row = main.getByRole('listitem').filter({ hasText: probe });
      await expect(row).toBeVisible();

      // An independent session of the same owner decides first. The browser's opened tray is
      // still the old pending view; repeated same decisions must be safe and never flip state.
      const endpoint = `/api/v1/message-requests/${requestId}/${terminal}`;
      if (terminal === 'accept') {
        for (let i = 0; i < 2; i++) {
          const receipt = await apiAs<RequestThread>(ownerToken, 'POST', endpoint);
          expect(receipt).toMatchObject({
            id: chat.id,
            request: { requestId, state: 'ACCEPTED', incoming: true },
          });
        }
      } else {
        for (let i = 0; i < 2; i++)
          expect(await apiAs(ownerToken, 'POST', endpoint)).toBeUndefined();
      }
      expect(await requests()).toEqual([]);
      await expect(row).toBeVisible();
      if (terminal === 'accept') {
        await row.getByRole('button', { name: 'Decline', exact: true }).click();
        await row.getByRole('button', { name: 'Yes, decline', exact: true }).click();
        await expect(row.getByRole('alert')).toContainText(
          'We could not confirm that request was declined.',
        );
        await expect(row.getByRole('button', { name: 'Yes, decline', exact: true })).toBeDisabled();
      } else {
        await row.getByRole('button', { name: 'Accept and reply', exact: true }).click();
        await expect(row.getByRole('alert')).toContainText('We could not confirm acceptance.');
        await expect(
          row.getByRole('button', { name: 'Accept and reply', exact: true }),
        ).toBeDisabled();
        await expect(row.getByRole('button', { name: 'Decline', exact: true })).toBeDisabled();
      }
      await expect(page).toHaveURL(/\/messages\/requests$/);
      await row.getByRole('link', { name: 'Open requests', exact: true }).click();
      await expect(main.getByText('No message requests.', { exact: true })).toBeVisible();
      await expect(main.getByText(probe, { exact: true })).toHaveCount(0);

      // The conflicting, stale UI did not reverse the actual prior owner decision.
      expect(await requests()).toEqual([]);
      const chatPath = '/api/v1/conversations/' + chat.id;
      if (terminal === 'accept') {
        const current = await apiAs<RequestThread>(ownerToken, 'GET', chatPath);
        expect(current).toMatchObject({
          id: chat.id,
          request: { requestId, state: 'ACCEPTED', incoming: true },
        });
      } else await expect(apiAs(ownerToken, 'GET', chatPath)).rejects.toThrow('404');
    },
  );
}
