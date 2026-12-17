import { expect, test, type Request } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';

function isLoopback(url: URL) {
  return (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    !url.username &&
    !url.password
  );
}

test('a pending profile save offers a fresh own profile without submitting again', async ({
  page,
}) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_BASE_URL), 'Requires an isolated local fixture');
  const api = new URL(API_URL);
  test.skip(
    !isLoopback(api) || api.pathname !== '/' || Boolean(api.search || api.hash),
    'Requires the loopback fixture API',
  );
  const account = await createVerifiedAccount('e2eprofilepending');
  await signIn(page, account);
  const route = '/settings/profile';
  const original = await page.goto(route);
  expect(original?.ok()).toBe(true);
  const target = new URL(page.url());
  expect(isLoopback(target)).toBe(true);
  expect(target.pathname).toBe(route);
  expect(target.search + target.hash).toBe('');

  const context = page.context();
  const initialPages = context.pages().length;
  const ctrl = page.getByRole('link', { name: 'Open profile settings in a new tab', exact: true });
  const renamed = `Review ${account.handle.slice(-8)}`;
  const name = page.getByLabel('Display name', { exact: true });
  await expect(ctrl).toHaveCount(0);

  // Both browser projects use Chromium. Pause the original browser request at the native
  // response stage: route.fetch would instead create a second request outside the browser.
  const session = await context.newCDPSession(page);
  let actionCount = 0;
  let manualReads = 0;
  let originalAction: string | undefined;
  let responseHeld = false;
  let interceptionEnabled = false;
  let receipt: { status: number; flight: boolean; redirect: boolean } | undefined;
  let fixtureFailed = false;
  const observeRead = (request: Request) => {
    if (
      request.url() === target.href &&
      request.method() === 'GET' &&
      request.isNavigationRequest()
    ) {
      manualReads++;
    }
  };
  context.on('request', observeRead);
  session.on('Fetch.requestPaused', (event) => {
    const onPaused = async () => {
      const { requestId, request, responseStatusCode, responseErrorReason, responseHeaders } =
        event;
      try {
        if (request.url !== target.href || request.method !== 'POST') {
          await session.send('Fetch.continueRequest', { requestId });
          return;
        }
        const responseStage = responseStatusCode !== undefined || responseErrorReason !== undefined;
        if (!responseStage) {
          const isAction = Object.keys(request.headers).some(
            (name) => name.toLowerCase() === 'next-action',
          );
          actionCount++;
          if (!isAction || actionCount !== 1) {
            fixtureFailed = true;
            await session.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
            return;
          }
          originalAction = requestId;
          await session.send('Fetch.continueRequest', { requestId, interceptResponse: true });
          return;
        }
        if (requestId !== originalAction || responseErrorReason) {
          fixtureFailed = true;
          await session.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
          return;
        }
        const headers = responseHeaders ?? [];
        receipt = {
          status: responseStatusCode ?? 0,
          flight: headers.some(
            ({ name, value }) =>
              name.toLowerCase() === 'content-type' &&
              value.split(';', 1)[0]?.trim() === 'text/x-component',
          ),
          redirect: headers.some(({ name }) =>
            ['location', 'x-action-redirect'].includes(name.toLowerCase()),
          ),
        };
        if (receipt.status !== 200 || !receipt.flight || receipt.redirect) {
          fixtureFailed = true;
          await session.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
          return;
        }
        responseHeld = true;
      } catch {
        fixtureFailed = true;
      }
    };
    void onPaused();
  });
  try {
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: target.href, requestStage: 'Request' }],
    });
    interceptionEnabled = true;
    await name.fill(renamed);
    await page.getByRole('button', { name: 'Save changes' }).click();
    const pending = page.getByRole('button', { name: 'Saving…', exact: true });
    await expect(pending).toBeDisabled();
    await expect
      .poll(() => ({ receipt, fixtureFailed }))
      .toEqual({ receipt: { status: 200, flight: true, redirect: false }, fixtureFailed: false });
    await expect(ctrl).toBeVisible();
    await expect(pending).toBeDisabled();
    await expect(page.getByText('Saved.', { exact: true })).toHaveCount(0);
    expect(context.pages()).toHaveLength(initialPages);
    expect(manualReads).toBe(0);
    expect(actionCount).toBe(1);
    await expect(ctrl).toHaveAttribute('href', route);
    await expect(ctrl).toHaveAttribute('target', '_blank');
    await expect(ctrl).toHaveAttribute('rel', 'noopener noreferrer');

    const [fresh] = await Promise.all([context.waitForEvent('page'), ctrl.click()]);
    try {
      await expect(fresh).toHaveURL(target.href);
      await expect(fresh.locator('input[name="handle"]')).toHaveValue(account.handle);
      await expect(fresh.getByLabel('Display name', { exact: true })).toHaveValue(renamed);
      await expect(page).toHaveURL(target.href);
      await expect(name).toHaveValue(renamed);
      await expect(pending).toBeDisabled();
      await expect(page.getByText('Saved.', { exact: true })).toHaveCount(0);
      expect(actionCount).toBe(1);
      expect(manualReads).toBe(1);
      expect(fixtureFailed).toBe(false);
    } finally {
      await fresh.close();
    }
  } finally {
    context.off('request', observeRead);
    try {
      if (responseHeld && originalAction !== undefined) {
        await session.send('Fetch.continueResponse', { requestId: originalAction });
      }
    } finally {
      try {
        if (interceptionEnabled) await session.send('Fetch.disable');
      } finally {
        await session.detach();
      }
    }
  }
});
