import { expect, test } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor, userIdFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageMemberView, PageView } from '@/lib/types';

test('current visible page role receipt and lost removal retire roster until explicit fresh review', async ({
  page,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account, token } = await createVerifiedPageAuthor('e2epageedit'),
    member = await createVerifiedAccount('e2erolemember');
  const memberId = await userIdFor(await tokenFor(member)),
    ownerId = await userIdFor(token);
  const brand = await apiAs<PageView>(token, 'POST', '/api/v1/pages', {
    name: 'Synthetic role receipt page',
    slug: `${account.handle}-roles`,
    category: 'Education',
  });
  const route = `/api/v1/pages/${brand.id}/roles`,
    href = `/pages/${brand.id}/roles`;
  const initial = await apiAs<PageMemberView[]>(token, 'POST', route, {
    userId: memberId,
    role: 'EDITOR',
  });
  expect(initial.find((row) => row.userId === memberId)).toMatchObject({
    userId: memberId,
    role: 'EDITOR',
  });
  expect(initial.find((row) => row.userId === ownerId)).toMatchObject({
    userId: ownerId,
    role: 'ADMIN',
  });
  // The assignment response can carry JVM nanoseconds before PostgreSQL rounds the
  // persisted timestamp to microseconds. Compare the exact durable row on both reads.
  const initialPersisted = await apiAs<PageMemberView[]>(token, 'GET', route);
  const initialMember = initialPersisted.find((row) => row.userId === memberId);
  expect(initialMember).toMatchObject({ userId: memberId, role: 'EDITOR' });
  expect(initialMember?.since).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  expect(initialPersisted.find((row) => row.userId === ownerId)).toMatchObject({
    userId: ownerId,
    role: 'ADMIN',
  });
  await signIn(page, account);
  await page.goto(href);
  const main = page.locator('main#main'),
    roster = main.locator('section[aria-labelledby="roles-heading"]');
  const row = roster
    .getByRole('listitem')
    .filter({ has: page.locator(`a[href="/u/${member.handle}"]`) });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('link', { name: member.displayName, exact: true })).toBeVisible();
  const select = row.getByRole('combobox');
  await expect(select).toBeEnabled();
  await expect(select).toHaveValue('EDITOR');
  await select.selectOption('ANALYST');
  await row.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(
    main.getByText('Role change confirmed. Review the current roster before another change.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(roster).toHaveCount(0);
  const updated = await apiAs<PageMemberView[]>(token, 'GET', route);
  expect(updated.find((r) => r.userId === memberId)).toMatchObject({
    userId: memberId,
    role: 'ANALYST',
    since: initialMember?.since,
  });
  const fresh = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === href &&
      response.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current roles', exact: true }).click();
  await fresh;
  await expect(select).toHaveValue('ANALYST');
  await row.getByRole('button', { name: 'Remove', exact: false }).click();
  let writes = 0;
  await page.route(`**${href}`, async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes(memberId)
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const response = await intercepted.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await intercepted.abort('failed');
  });
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(
    main.getByText(
      'We couldn’t confirm this role change. Review the current roster before trying again.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(roster).toHaveCount(0);
  const remaining = await apiAs<PageMemberView[]>(token, 'GET', route);
  expect(remaining.find((r) => r.userId === memberId)).toBeUndefined();
  expect(remaining.find((r) => r.userId === ownerId)).toMatchObject({ role: 'ADMIN' });
  expect(writes).toBe(1);
  const reviewed = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === href &&
      response.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current roles', exact: true }).click();
  await reviewed;
  await expect(roster).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(writes).toBe(1);
});
