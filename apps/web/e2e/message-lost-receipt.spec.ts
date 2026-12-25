import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

test('a confirmed server send with a lost response preserves draft, read-only check clears it without duplicate', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses disposable local API accounts',
  );
  test.slow();
  const sender = await createVerifiedAccount('lostreceipt');
  const recipient = await createVerifiedAccount('receiptrecipient');
  await befriend(sender, recipient);
  const senderToken = await tokenFor(sender),
    recipientToken = await tokenFor(recipient);
  const chat = await apiAs<{ id: string }>(senderToken, 'POST', '/api/v1/conversations/direct', {
    userId: await userIdFor(recipientToken),
  });
  const endpoint = '/api/v1/conversations/' + chat.id + '/messages';
  const routePath = '/messages/' + chat.id;
  const text = 'Confirmed but lost receipt ' + Date.now();
  const read = async () =>
    (await apiAs<{ body: string; id: string }[]>(recipientToken, 'GET', endpoint)).filter(
      (m) => m.body === text,
    );
  await signIn(page, sender);
  await page.goto(routePath);
  const main = page.locator('main#main');
  const draft = main.getByLabel('Write a message');
  await draft.fill(text);
  let dropped = 0;
  await page.route('**' + routePath, async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.postData()?.includes(text) && dropped === 0) {
      dropped++;
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      // The real action reached its backend. Only the browser-facing response is lost.
      await route.abort();
    } else await route.continue();
  });
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  const review = main.getByRole('button', { name: 'Check whether sent', exact: true });
  await expect(review).toBeVisible();
  await expect(draft).toHaveValue(text);
  await expect(main.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(dropped).toBe(1);
  expect(await read()).toHaveLength(1);
  await review.click();
  await expect(draft).toHaveValue('');
  await expect(review).toHaveCount(0);
  expect(await read()).toHaveLength(1);
  await page.reload();
  await expect(main.getByRole('listitem').getByText(text, { exact: true })).toHaveCount(1);
});
