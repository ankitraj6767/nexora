import { expect, test } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor, userIdFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { PageMemberView, PageView } from '@/lib/types';
test('owner explicit selected admin transfer checks actual global eligibility, confirmed transfer retires old owner controls', async ({
  page,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const owner = await createVerifiedPageAuthor('e2epageedit'),
    eligible = await createVerifiedPageAuthor('e2epageedit'),
    ineligible = await createVerifiedAccount('e2eordinaryheir');
  const ownerId = await userIdFor(owner.token),
    eligibleId = await userIdFor(eligible.token),
    ineligibleId = await userIdFor(await tokenFor(ineligible));
  const brand = await apiAs<PageView>(owner.token, 'POST', '/api/v1/pages', {
      name: 'Synthetic ownership receipt',
      slug: `${owner.account.handle}-owner`,
      category: 'Education',
    }),
    href = `/pages/${brand.id}/roles`,
    route = `/api/v1/pages/${brand.id}`;
  for (const target of [eligibleId, ineligibleId]) {
    const roster = await apiAs<PageMemberView[]>(owner.token, 'POST', `${route}/roles`, {
      userId: target,
      role: 'ADMIN',
    });
    expect(roster.find((row) => row.userId === target)).toMatchObject({
      userId: target,
      role: 'ADMIN',
    });
  }
  await signIn(page, owner.account);
  await page.goto(href);
  const main = page.locator('main#main'),
    roster = main.locator('section[aria-labelledby="roles-heading"]');
  async function open(account: { displayName: string; handle: string }) {
    const row = roster
      .getByRole('listitem')
      .filter({ has: page.locator(`a[href="/u/${account.handle}"]`) });
    await expect(row).toHaveCount(1);
    const button = row.getByRole('button', {
      name: `Transfer ownership to ${account.displayName}`,
      exact: true,
    });
    await expect(button).toBeEnabled();
    await button.click();
    const typed = row.getByLabel('Selected admin handle (including @)', { exact: true }),
      confirm = row.getByRole('button', { name: 'Confirm ownership transfer', exact: true });
    await typed.fill('wrong');
    await expect(confirm).toBeDisabled();
    await typed.fill(`@${account.handle}`);
    await expect(confirm).toBeEnabled();
    return { row, confirm };
  }
  const denied = await open(ineligible);
  await denied.confirm.click();
  await expect(
    denied.row.getByText(
      'This admin is not currently eligible to own the page. No transfer was confirmed.',
      { exact: true },
    ),
  ).toBeVisible();
  expect(await apiAs<PageView>(owner.token, 'GET', route)).toMatchObject({
    ownerUserId: ownerId,
    viewerRole: 'ADMIN',
  });
  await denied.row.getByRole('button', { name: 'Cancel', exact: true }).click();
  const accepted = await open(eligible.account);
  await accepted.confirm.click();
  await expect(
    main.getByText(
      'Ownership transfer was confirmed. You remain an admin. Review the current roles.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(roster).toHaveCount(0);
  expect(await apiAs<PageView>(owner.token, 'GET', route)).toMatchObject({
    ownerUserId: eligibleId,
    viewerRole: 'ADMIN',
  });
  expect(await apiAs<PageView>(eligible.token, 'GET', route)).toMatchObject({
    ownerUserId: eligibleId,
    viewerRole: 'ADMIN',
  });
  const review = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === href &&
      response.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current roles', exact: true }).click();
  await review;
  await expect(
    roster
      .getByRole('listitem')
      .filter({ has: page.locator(`a[href="/u/${eligible.account.handle}"]`) }),
  ).toContainText('Owner');
  await expect(roster.getByRole('button', { name: /Transfer ownership to / })).toHaveCount(0);
  // A second isolated page proves an actually committed but lost transfer does not replay or keep stale owner controls.
  const second = await apiAs<PageView>(owner.token, 'POST', '/api/v1/pages', {
    name: 'Synthetic lost owner transfer',
    slug: `${owner.account.handle}-owner-lost`,
    category: 'Education',
  });
  const secondRoute = `/api/v1/pages/${second.id}`,
    secondHref = `/pages/${second.id}/roles`;
  await apiAs<PageMemberView[]>(owner.token, 'POST', `${secondRoute}/roles`, {
    userId: eligibleId,
    role: 'ADMIN',
  });
  await page.goto(secondHref);
  const lost = await open(eligible.account);
  let writes = 0;
  await page.route(`**${secondHref}`, async (intercepted) => {
    if (
      intercepted.request().method() !== 'POST' ||
      !intercepted.request().postData()?.includes(eligibleId)
    ) {
      await intercepted.continue();
      return;
    }
    writes++;
    const response = await intercepted.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await intercepted.abort('failed');
  });
  await lost.confirm.click();
  await expect(
    main.getByText(
      'We couldn’t confirm this ownership transfer. Review current roles before taking another action.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(roster).toHaveCount(0);
  expect(await apiAs<PageView>(owner.token, 'GET', secondRoute)).toMatchObject({
    ownerUserId: eligibleId,
    viewerRole: 'ADMIN',
  });
  expect(writes).toBe(1);
  const reviewed = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === secondHref &&
      response.status() === 200,
  );
  await main.getByRole('link', { name: 'Review current roles', exact: true }).click();
  await reviewed;
  await expect(
    roster
      .getByRole('listitem')
      .filter({ has: page.locator(`a[href="/u/${eligible.account.handle}"]`) }),
  ).toContainText('Owner');
  await expect(roster.getByRole('button', { name: /Transfer ownership to / })).toHaveCount(0);
  expect(writes).toBe(1);
});
