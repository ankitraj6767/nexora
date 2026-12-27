import { expect, test, type Page as BrowserPage } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor, userIdFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import type { MessageView } from '@/lib/types';
const loopback = (hostname: string) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
test('standalone native document upload and committed lost send retain unrelated text, recipient sees exact original', async ({
  page,
  browser,
  context,
  request,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) || !loopback(new URL(API_URL).hostname),
    'Disposable synthetic document storage only',
  );
  test.slow();
  const sender = await createVerifiedAccount('msgdocalice'),
    recipient = await createVerifiedAccount('msgdocbob');
  await befriend(sender, recipient);
  const senderToken = await tokenFor(sender),
    recipientToken = await tokenFor(recipient),
    senderId = await userIdFor(senderToken),
    recipientId = await userIdFor(recipientToken);
  const conversation = await apiAs<{ id: string }>(
      senderToken,
      'POST',
      '/api/v1/conversations/direct',
      { userId: recipientId },
    ),
    path = `/messages/${conversation.id}`,
    route = `/api/v1/conversations/${conversation.id}/messages?limit=50`;
  await signIn(page, sender);
  await page.goto(path);
  const main = page.locator('main#main'),
    textDraft = main.getByLabel('Write a message', { exact: true }),
    textSend = main.getByRole('button', { name: 'Send', exact: true });
  const retained = 'Separate unsent synthetic text draft';
  await textDraft.fill(retained);
  async function prepare(name: string, body: string) {
    const chooser = main.getByLabel('Add document', { exact: true });
    await expect(chooser).toBeEnabled();
    await chooser.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
    await expect(textSend).toBeDisabled();
    await expect(textDraft).toHaveValue(retained);
    await main.getByRole('button', { name: 'Upload document', exact: true }).click();
    const send = main.getByRole('button', { name: 'Send document', exact: true }),
      check = main.getByRole('button', { name: 'Check document status', exact: true });
    await expect
      .poll(
        async () => {
          if ((await send.isVisible()) && (await send.isEnabled())) return true;
          if ((await check.isVisible()) && (await check.isEnabled())) await check.click();
          return false;
        },
        { timeout: 30000 },
      )
      .toBe(true);
    await expect(main.getByText('Document is ready to send.', { exact: true })).toBeVisible();
    return send;
  }
  const firstBody = 'Synthetic document witness one.',
    first = await prepare('witness-one.txt', firstBody);
  await first.click();
  await expect(
    main.getByText('Document sent. Review the current conversation to see it.', { exact: true }),
  ).toBeVisible();
  await expect(textDraft).toHaveValue(retained);
  await expect(textSend).toBeEnabled();
  const firstMessages = (await apiAs<MessageView[]>(senderToken, 'GET', route)).filter(
    (m) => m.kind === 'DOCUMENT',
  );
  expect(firstMessages).toHaveLength(1);
  expect(firstMessages[0]).toMatchObject({
    conversationId: conversation.id,
    senderId,
    kind: 'DOCUMENT',
    media: [
      {
        kind: 'DOCUMENT',
        status: 'READY',
        contentType: 'text/plain',
        renditions: [{ variant: 'ORIGINAL', byteSize: Buffer.byteLength(firstBody) }],
      },
    ],
  });
  expect(firstMessages[0]?.body ?? '').toBe('');
  expect(firstMessages[0]?.clientId).toBeTruthy();
  const recipientContext = await browser.newContext();
  try {
    const recipientPage = await recipientContext.newPage();
    await signIn(recipientPage, recipient);
    await recipientPage.goto(path);
    async function visibleOriginal(target: BrowserPage) {
      const link = target
        .locator('main#main')
        .getByRole('link', { name: 'Open document', exact: true });
      await expect(link).toHaveCount(1);
      await expect(link).toBeVisible();
      const href = await link.getAttribute('href');
      if (!href) throw Error('Expected authorized document URL');
      const url = new URL(href);
      expect(loopback(url.hostname)).toBe(true);
      const response = await request.get(url.toString(), { maxRedirects: 0 });
      expect(response.status()).toBe(200);
      expect(await response.text()).toBe(firstBody);
    }
    await visibleOriginal(recipientPage);
    const recipientMessages = await apiAs<MessageView[]>(recipientToken, 'GET', route);
    expect(recipientMessages.find((m) => m.id === firstMessages[0]?.id)?.media[0]?.id).toBe(
      firstMessages[0]?.media[0]?.id,
    );
    const opened = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review conversation (opens in a new tab)', exact: true })
      .click();
    const review = await opened;
    try {
      await visibleOriginal(review);
      await expect(textDraft).toHaveValue(retained);
    } finally {
      await review.close();
    }
    const secondBody = 'Synthetic document witness two, distinct.',
      second = await prepare('witness-two.txt', secondBody);
    let writes = 0,
      actionId: string | undefined;
    await page.route(`**${path}`, async (intercepted) => {
      const payload = intercepted.request().postData(),
        action = intercepted.request().headers()['next-action'];
      if (
        intercepted.request().method() !== 'POST' ||
        !payload?.includes('clientId') ||
        !payload.includes('assetId') ||
        !action
      ) {
        await intercepted.continue();
        return;
      }
      actionId ??= action;
      if (action !== actionId) {
        await intercepted.continue();
        return;
      }
      writes++;
      const response = await intercepted.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await intercepted.abort('failed');
    });
    await second.click();
    await expect(
      main.getByText(
        'We couldn’t confirm whether this document was sent. Your document is retained for review; it will not be sent again automatically.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(main.getByText('witness-two.txt', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Send document', exact: true })).toHaveCount(0);
    await expect(
      main.getByRole('button', { name: 'Remove file selection', exact: true }),
    ).toHaveCount(0);
    await expect(textDraft).toHaveValue(retained);
    await expect(textSend).toBeDisabled();
    const both = (await apiAs<MessageView[]>(senderToken, 'GET', route)).filter(
      (m) => m.kind === 'DOCUMENT',
    );
    expect(both).toHaveLength(2);
    const newest = both.find((m) => m.id !== firstMessages[0]?.id);
    expect(newest).toMatchObject({
      senderId,
      kind: 'DOCUMENT',
      media: [
        {
          kind: 'DOCUMENT',
          status: 'READY',
          contentType: 'text/plain',
          renditions: [{ variant: 'ORIGINAL', byteSize: Buffer.byteLength(secondBody) }],
        },
      ],
    });
    expect(newest?.clientId).toBeTruthy();
    expect(newest?.clientId).not.toBe(firstMessages[0]?.clientId);
    expect(writes).toBe(1);
    await main
      .getByRole('button', { name: 'Check whether the document was sent', exact: true })
      .click();
    await expect(
      main.getByText('Document sent. Review the current conversation to see it.', { exact: true }),
    ).toBeVisible();
    await expect(textDraft).toHaveValue(retained);
    await expect(textSend).toBeEnabled();
    expect(writes).toBe(1);
    expect(
      (await apiAs<MessageView[]>(senderToken, 'GET', route)).filter((m) => m.kind === 'DOCUMENT'),
    ).toHaveLength(2);
  } finally {
    await recipientContext.close();
  }
});
