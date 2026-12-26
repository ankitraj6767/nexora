import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  API_URL,
  clearRateLimits,
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  sql,
} from './helpers/staff';

const policy = 'spam.unsolicited-bulk-content';
const privateRationale = 'Synthetic reviewer-only rationale; not part of the appellant notice.';
const outcomeNote = 'The report was mistaken. The original warning has been reversed.';

function call(token: string, path: string, body?: unknown) {
  return fetch(`${API_URL}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
      Authorization: `Bearer ${token}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function consoleToken(page: Page): Promise<string> {
  const token = (await page.context().cookies()).find((cookie) => cookie.name === 'nxs_at')?.value;
  if (!token) throw new Error('Synthetic console session was not issued.');
  return token;
}

async function staff(prefix: string, role: string) {
  const { account, accessToken } = await createAccount(prefix);
  await enrolTotp(account, accessToken);
  grantRole(account, role);
  return account;
}

interface QueueRow {
  appealId: string;
  status: string;
  canAssign: boolean;
  canDecide: boolean;
  originalDecision?: { caseId: string; action: string; policyRule: string } | null;
}

async function queueRow(token: string, appealId: string): Promise<QueueRow> {
  const response = await call(token, '/moderation/appeals?limit=50');
  expect(response.status).toBe(200);
  const rows = (await response.json()) as QueueRow[];
  const row = rows.find((candidate) => candidate.appealId === appealId);
  if (!row) throw new Error('Synthetic appeal not found in the authorized waiting queue.');
  return row;
}

function appealCard(page: Page, appealId: string) {
  return page.locator('li').filter({ has: page.locator(`[title="${appealId}"]`) });
}

test('a real report, warning and appeal require an independent authorized review and a terminal outcome', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const subject = await createAccount('apls');
  const reporter = await createAccount('aplr');
  const originalReviewer = await staff('aplo', 'SENIOR_MODERATOR');
  const support = await staff('aplp', 'SUPPORT');
  const independentReviewer = await staff('apli', 'SENIOR_MODERATOR');

  clearRateLimits();
  const reported = await call(reporter.accessToken, '/reports', {
    reason: 'SPAM',
    targetType: 'USER',
    targetId: subject.account.userId,
  });
  expect(reported.status).toBe(201);
  const { caseId } = (await reported.json()) as { caseId: string };

  await signIn(page, originalReviewer);
  const originalToken = await consoleToken(page);
  const openCase = await call(originalToken, `/moderation/cases/${caseId}`);
  expect(openCase.status).toBe(200);
  const details = (await openCase.json()) as {
    summary: { status: string; caseId: string; queueName: string };
    reports: unknown[];
  };
  expect(details.summary.caseId).toBe(caseId);
  expect(details.summary.status).toBe('OPEN');
  expect(details.summary.queueName).toBeTruthy();
  expect(details.reports).toHaveLength(1);

  // Select this exact synthetic reported case, without claiming unrelated cases in the shared test queue.
  // The warning itself is sent through the actual authorized moderation API.
  const lockToken = randomUUID();
  sql(`UPDATE moderation_case SET assignee_id = '${originalReviewer.userId}', locked_at = now(),
         lock_expires_at = now() + interval '20 minutes', lock_token = '${lockToken}', status = 'IN_REVIEW'
       WHERE id = '${caseId}'`);
  const decided = await call(originalToken, `/moderation/cases/${caseId}/decision`, {
    action: 'WARNING',
    lockToken,
    policyRule: policy,
    rationale: privateRationale,
  });
  expect(decided.status).toBe(201);
  const { decisionId } = (await decided.json()) as { decisionId: string };

  const standing = await call(subject.accessToken, '/account-status');
  expect(standing.status).toBe(200);
  const standingBody = (await standing.json()) as {
    inGoodStanding: boolean;
    activeStrikes: number;
    notices: { decisionId: string; policyRule: string; appealable: boolean }[];
  };
  expect(standingBody.inGoodStanding).toBe(false);
  expect(standingBody.activeStrikes).toBe(1);
  expect(standingBody.notices).toContainEqual(
    expect.objectContaining({ decisionId, policyRule: policy, appealable: true }),
  );
  expect(JSON.stringify(standingBody)).not.toContain(privateRationale);

  // The reporter cannot appeal another account's warning or see the private staff queue.
  expect((await call(reporter.accessToken, '/appeals', { decisionId })).status).toBe(404);
  expect((await call(reporter.accessToken, '/moderation/appeals')).status).toBe(403);

  const filed = await call(subject.accessToken, '/appeals', {
    decisionId,
    statement: 'This was my own original text.',
  });
  expect(filed.status).toBe(201);
  const { appealId } = (await filed.json()) as { appealId: string };

  const originalRow = await queueRow(originalToken, appealId);
  expect(originalRow.canAssign).toBe(false);
  expect(originalRow.canDecide).toBe(false);
  expect(originalRow.originalDecision ?? null).toBeNull();
  expect((await call(originalToken, `/moderation/appeals/${appealId}/assign`, {})).status).toBe(
    403,
  );
  expect(
    (await call(originalToken, `/moderation/appeals/${appealId}/decision`, { outcome: 'UPHELD' }))
      .status,
  ).toBe(403);
  await page.goto('/appeals');
  await expect(appealCard(page, appealId).getByText('Read-only appeal')).toBeVisible();

  const baseURL = new URL(page.url()).origin;
  const supportContext = await browser.newContext({ baseURL });
  const reviewContext = await browser.newContext({ baseURL });
  try {
    const supportPage = await supportContext.newPage();
    await signIn(supportPage, support);
    const supportToken = await consoleToken(supportPage);
    const supportRow = await queueRow(supportToken, appealId);
    expect(supportRow.canAssign).toBe(false);
    expect(supportRow.canDecide).toBe(false);
    expect(supportRow.originalDecision ?? null).toBeNull();
    expect((await call(supportToken, `/moderation/appeals/${appealId}/assign`, {})).status).toBe(
      403,
    );
    expect(
      (await call(supportToken, `/moderation/appeals/${appealId}/decision`, { outcome: 'UPHELD' }))
        .status,
    ).toBe(403);
    await supportPage.goto('/appeals');
    await expect(appealCard(supportPage, appealId).getByText('Read-only appeal')).toBeVisible();

    const reviewPage = await reviewContext.newPage();
    await signIn(reviewPage, independentReviewer);
    const reviewerToken = await consoleToken(reviewPage);
    const eligible = await queueRow(reviewerToken, appealId);
    expect(eligible.canAssign).toBe(true);
    expect(eligible.canDecide).toBe(true);
    expect(eligible.originalDecision).toMatchObject({
      caseId,
      action: 'WARNING',
      policyRule: policy,
    });
    expect(JSON.stringify(eligible)).not.toContain(privateRationale);
    await reviewPage.goto('/appeals');
    const card = appealCard(reviewPage, appealId);
    const context = card.getByRole('region', { name: 'Original decision' });
    await expect(context.getByText('Warning', { exact: true })).toBeVisible();
    await expect(context.getByText(policy, { exact: true })).toBeVisible();
    await expect(context.getByRole('link', { name: /Open original case/ })).toHaveAttribute(
      'href',
      `/cases/${caseId}`,
    );

    await card.getByText('Review this appeal', { exact: true }).click();
    await card.getByRole('button', { name: 'Assign to me', exact: true }).click();
    const assignment = reviewPage.getByRole('dialog', { name: 'Take this appeal into review?' });
    await assignment.getByRole('button', { name: 'Assign to me', exact: true }).click();
    await expect(card.getByRole('status')).toContainText('Assigned to you');
    expect(await queueRow(reviewerToken, appealId)).toMatchObject({
      status: 'IN_REVIEW',
      canAssign: false,
      canDecide: true,
    });
    const subjectAppeals = await call(subject.accessToken, '/appeals');
    expect(subjectAppeals.status).toBe(200);
    expect(await subjectAppeals.json()).toContainEqual(
      expect.objectContaining({ appealId, status: 'IN_REVIEW' }),
    );
    await expect(card.getByRole('button', { name: 'Assign to me', exact: true })).toHaveCount(0);
    await card.getByRole('radio', { name: /Overturn/ }).check();
    const overturn = card.getByRole('button', { name: 'Overturn appeal' });
    await expect(overturn).toBeDisabled();
    await card.getByLabel(/Note to the appellant/).fill(outcomeNote);
    await overturn.click();
    const confirmation = reviewPage.getByRole('dialog', { name: 'Overturn this appeal?' });
    await expect(confirmation.getByText(policy, { exact: true })).toBeVisible();
    await expect(confirmation.getByText('Warning', { exact: true })).toBeVisible();
    await confirmation.getByRole('button', { name: 'Overturn', exact: true }).click();
    await expect(card.getByRole('status')).toContainText('Appeal overturned');

    // Even a properly authorized reviewer cannot reopen or decide a terminal appeal again.
    expect((await call(reviewerToken, `/moderation/appeals/${appealId}/assign`, {})).status).toBe(
      409,
    );
    expect(
      (await call(reviewerToken, `/moderation/appeals/${appealId}/decision`, { outcome: 'UPHELD' }))
        .status,
    ).toBe(409);

    const restored = await call(subject.accessToken, '/account-status');
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ inGoodStanding: true, activeStrikes: 0 });
    const outcomes = await call(subject.accessToken, '/appeals');
    expect(outcomes.status).toBe(200);
    expect(await outcomes.json()).toContainEqual(
      expect.objectContaining({ appealId, status: 'DECIDED', outcome: 'OVERTURNED', outcomeNote }),
    );
  } finally {
    await supportContext.close();
    await reviewContext.close();
  }
});
