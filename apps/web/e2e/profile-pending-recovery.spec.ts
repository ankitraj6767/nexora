import { expect, test, type Route } from '@playwright/test';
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

  const context = page.context();
  const initialPages = context.pages().length;
  const ctrl = page.getByRole('link', { name: 'Open profile settings in a new tab', exact: true });
  const renamed = `Review ${account.handle.slice(-8)}`;
  const name = page.getByLabel('Display name', { exact: true });
  await expect(ctrl).toHaveCount(0);

  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let actionCount = 0;
  let observeStatus: (status: number) => void = () => {};
  const receivedStatus = new Promise<number>((resolve) => {
    observeStatus = resolve;
  });
  const matches = (url: URL) => url.origin === target.origin && url.pathname === route;
  const hold = async (intercepted: Route) => {
    const request = intercepted.request();
    if (request.method() !== 'POST' || !request.headers()['next-action']) {
      await intercepted.fallback();
      return;
    }
    actionCount++;
    if (actionCount !== 1) {
      await intercepted.abort();
      return;
    }
    // Deliver one real save to the synthetic API. Hold only its browser acknowledgement.
    const response = await intercepted.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10_000 });
    observeStatus(response.status());
    await held;
    await intercepted.fulfill({ response });
  };
  await page.route(matches, hold);
  try {
    await name.fill(renamed);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(ctrl).toBeVisible();
    expect(await receivedStatus).toBe(200);
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(page.getByText('Saved.', { exact: true })).toHaveCount(0);
    expect(context.pages()).toHaveLength(initialPages);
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
      await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
      expect(actionCount).toBe(1);
    } finally {
      await fresh.close();
    }
  } finally {
    release();
    await page.unroute(matches, hold);
  }
});
