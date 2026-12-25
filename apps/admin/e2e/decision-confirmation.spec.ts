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

async function claimedReport(page: Page, prefix: string) {
  const { account: subject } = await createAccount(`${prefix}s`);
  const { accessToken: reporterToken } = await createAccount(`${prefix}r`);
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/reports`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
      Authorization: `Bearer ${reporterToken}`,
    },
    body: JSON.stringify({ reason: 'SPAM', targetType: 'USER', targetId: subject.userId }),
  });
  if (response.status !== 201) {
    throw new Error(`report failed: ${response.status} ${await response.text()}`);
  }
  const { caseId } = (await response.json()) as { caseId: string };
  const { account: moderator, accessToken } = await createAccount(`${prefix}m`);
  await enrolTotp(moderator, accessToken);
  grantRole(moderator, 'MODERATOR');

  // Synthetic exact case, as the queue suite claims it. The actual decision goes through the API.
  const lockToken = randomUUID();
  sql(`UPDATE moderation_case SET assignee_id = '${moderator.userId}', locked_at = now(),
         lock_expires_at = now() + interval '20 minutes', lock_token = '${lockToken}', status = 'IN_REVIEW'
       WHERE id = '${caseId}'`);
  await signIn(page, moderator);
  await page.goto(`/cases/${caseId}?lock=${lockToken}`);
  return { caseId, subject };
}

function decisionCount(caseId: string): string {
  return sql(`SELECT count(*) FROM moderation_decision WHERE case_id = '${caseId}'`);
}

const policy = 'spam.insufficient-evidence';

test.describe('moderation decision confirmation', () => {
  test('cancel preserves the draft and only an explicit confirmation writes a decision', async ({
    page,
  }) => {
    const { caseId, subject } = await claimedReport(page, 'mdcf');
    const review = page.getByRole('button', { name: 'Review decision' });
    const action = page.getByLabel('Action', { exact: true });
    const citation = page.getByLabel('Policy rule broken');
    const confirmation = page.getByRole('dialog', { name: 'Confirm moderation decision' });

    await expect(review).toBeDisabled();
    await action.selectOption('FEATURE_RESTRICTION');
    await review.click();
    await expect(
      page.getByRole('alert').filter({ hasText: /Cite the specific rule/ }),
    ).toBeVisible();
    await expect(confirmation).not.toBeVisible();

    await citation.fill(policy);
    await page.getByLabel('Duration (seconds)').fill('1800');
    await review.click();
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByText(caseId, { exact: true })).toBeVisible();
    await expect(confirmation.getByText(`@${subject.handle}`, { exact: true })).toBeVisible();
    await expect(confirmation.getByText('Feature restriction', { exact: true })).toBeVisible();
    await expect(confirmation.getByText(policy, { exact: true })).toBeVisible();
    await expect(confirmation.getByText('1,800 seconds', { exact: true })).toBeVisible();
    expect(decisionCount(caseId)).toBe('0');

    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirmation).not.toBeVisible();
    await expect(citation).toHaveValue(policy);
    await expect(page.getByLabel('Duration (seconds)')).toHaveValue('1800');
    expect(decisionCount(caseId)).toBe('0');

    await action.selectOption('NO_ACTION');
    await review.click();
    await expect(confirmation.getByText('No action', { exact: true })).toBeVisible();
    await expect(confirmation.getByText('Duration', { exact: true })).toHaveCount(0);
    await confirmation.getByRole('button', { name: 'Record decision' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Decision recorded: No action' }),
    ).toBeVisible();
    expect(decisionCount(caseId)).toBe('1');
    expect(sql(`SELECT action FROM moderation_decision WHERE case_id = '${caseId}'`)).toBe(
      'NO_ACTION',
    );
  });

  test('the backend refuses a stale token and the same page cannot resubmit it', async ({
    page,
  }) => {
    const { caseId } = await claimedReport(page, 'mdst');
    const review = page.getByRole('button', { name: 'Review decision' });
    await page.getByLabel('Action', { exact: true }).selectOption('NO_ACTION');
    await page.getByLabel('Policy rule broken').fill(policy);
    await review.click();

    // Another claim replaced the receipt while this confirmation was open.
    sql(`UPDATE moderation_case SET lock_token = '${randomUUID()}' WHERE id = '${caseId}'`);
    await page
      .getByRole('dialog', { name: 'Confirm moderation decision' })
      .getByRole('button', { name: 'Record decision' })
      .click();
    await expect(
      page.getByRole('alert').filter({ hasText: /Another reviewer is working/ }),
    ).toBeVisible();
    await expect(review).toBeDisabled();
    expect(decisionCount(caseId)).toBe('0');
  });
});
