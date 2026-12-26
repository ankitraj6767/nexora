import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/** Only the disposable loopback test backend: never exercise account lifecycle against a remote environment. */
function local(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

test('synthetic owner pauses, returns, schedules deletion and cancels before erasure', async ({
  page,
  baseURL,
}) => {
  test.skip(
    !local(API_URL) || !local(baseURL),
    'Lifecycle fixture requires isolated loopback API and web.',
  );
  test.setTimeout(180_000);
  const account = await createVerifiedAccount('e2elifecycle');
  await signIn(page, account);
  await page.goto('/settings/account');
  const main = page.getByRole('main');
  const none = main
    .getByText('No open account deletion request was found.', { exact: true })
    .filter({ visible: true });
  const status = main.locator('section[aria-labelledby="deletion-status"]');
  // The actual pending paragraph includes the scheduled date after the title.
  const pending = status
    .getByText(/^Your account is scheduled for deletion Scheduled date:/)
    .filter({ visible: true });
  await expect(none).toBeVisible();
  await main
    .getByRole('button', { name: 'Deactivate account', exact: true })
    .filter({ visible: true })
    .click();
  await main
    .getByRole('button', { name: 'Deactivate', exact: true })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/\/login$/);

  await signIn(page, account); // Backend's real successful reactivation path.
  await page.goto('/settings/account');
  await expect(none).toBeVisible();
  await main
    .getByRole('button', { name: 'Delete account', exact: true })
    .filter({ visible: true })
    .click();
  await main
    .getByLabel('Your password', { exact: true })
    .filter({ visible: true })
    .fill(account.password);
  await main
    .getByRole('button', { name: 'Delete my account', exact: true })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/\/login$/);

  // Authentication alone does not cancel a scheduled deletion.
  await signIn(page, account);
  await page.goto('/settings/account');
  await expect(pending).toBeVisible();
  await expect(status.locator('time[datetime]')).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Delete account', exact: true }).filter({ visible: true }),
  ).toHaveCount(0);
  await expect(
    main.getByRole('button', { name: 'Deactivate account', exact: true }).filter({ visible: true }),
  ).toHaveCount(0);
  const cancel = main
    .getByRole('button', { name: 'Keep my account', exact: true })
    .filter({ visible: true });
  await expect(cancel).toBeEnabled();
  await cancel.click();
  // Use the actual authorized status, never the capped history or disappearance of a control.
  const check = main
    .getByRole('link', { name: 'Check deletion status', exact: true })
    .filter({ visible: true });
  await expect(none.or(check).first()).toBeVisible();
  // The recovery link can disappear as the authoritative NONE receipt settles. Read the
  // exact own status instead of racing a click on a transient link or repeating cancellation.
  const token = await tokenFor(account);
  await expect
    .poll(
      () =>
        apiAs<{ state: string }>(token, 'GET', '/api/v1/users/me/deletion-status').catch(
          () => null,
        ),
      { timeout: 15000 },
    )
    .toEqual({ state: 'NONE' });
  await page.goto('/settings/account?deletionStatus=check');
  await expect(none).toBeVisible();
  await page.goto('/settings/account');
  await expect(
    main.getByRole('button', { name: 'Delete account', exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Keep my account', exact: true }).filter({ visible: true }),
  ).toHaveCount(0);
});
