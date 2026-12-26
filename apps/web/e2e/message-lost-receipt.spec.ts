import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

test('a lost send receipt confirms by read or explicit capability-gated same-key retry without duplicate or draft loss', async ({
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
  const meta = await apiAs<{ capabilities?: { keyedMessageReplay?: unknown } }>(
    null,
    'GET',
    '/api/v1/meta/config',
  );
  const enabled = meta.capabilities?.keyedMessageReplay === true;
  const routePath = '/messages/' + chat.id;
  const text = 'Confirmed but lost receipt ' + Date.now();
  let dropText = text;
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
    if (request.method() === 'POST' && request.postData()?.includes(dropText) && dropped === 0) {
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
  await expect(review).toBeEnabled();
  await expect(draft).toHaveValue(text);
  await expect(main.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(dropped).toBe(1);
  expect(await read()).toHaveLength(1);
  const original = (
    await apiAs<{ id: string; body: string; clientId?: string }[]>(senderToken, 'GET', endpoint)
  ).find((message) => message.body === text);
  expect(original?.clientId).toBeTruthy();
  const retry = main.getByRole('button', { name: 'Retry same message', exact: true });
  if (enabled) {
    await expect(retry).toBeVisible();
    await retry.click();
  } else {
    await expect(retry).toHaveCount(0);
    await review.click();
  }
  await expect(draft).toHaveValue('');
  await expect(review).toHaveCount(0);
  expect(await read()).toHaveLength(1);
  const final = (
    await apiAs<{ id: string; body: string; clientId?: string }[]>(senderToken, 'GET', endpoint)
  ).filter((message) => message.body === text);
  expect(final).toHaveLength(1);
  expect(final[0]).toMatchObject({ id: original?.id, clientId: original?.clientId });
  await page.reload();
  await expect(main.getByRole('listitem').getByText(text, { exact: true })).toHaveCount(1);

  // A later edit must never be sent under the old key or cleared by the old receipt.
  dropText = 'Second original ' + Date.now();
  dropped = 0;
  await draft.fill(dropText);
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(review).toBeVisible();
  await expect(review).toBeEnabled();
  if (enabled) await expect(retry).toBeVisible();
  const later = 'Later unsent draft ' + Date.now();
  await draft.fill(later);
  await expect(retry).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await review.click();
  await expect(review).toHaveCount(0);
  await expect(draft).toHaveValue(later);
  const messages = await apiAs<{ body: string }[]>(recipientToken, 'GET', endpoint);
  expect(messages.filter((message) => message.body === dropText)).toHaveLength(1);
  expect(messages.some((message) => message.body === later)).toBe(false);
});
