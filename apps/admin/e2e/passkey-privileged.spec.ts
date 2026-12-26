import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import {
  API_URL,
  clearRateLimits,
  createAccount,
  grantRole,
  type StaffAccount,
} from './helpers/staff';

/**
 * A real passkey for an `ADMIN`, then the two console writes that only a passkey-backed session may make:
 * an account-state change (`admin:user:state:write`) and a role grant (`admin:role:grant`), plus the
 * matching revoke (`admin:role:revoke`). Finishes by reading the audit rows those writes produced through
 * the console's own audit trail screen.
 *
 * <h2>Why this exists next to `passkey.spec.ts`</h2>
 * `passkey.spec.ts` proves the ceremony and one TRUST_SAFETY_ADMIN write. The account-state and role-grant
 * routes had no browser test at all: every other spec that reaches ADMIN stands the hardware factor in with
 * an `UPDATE auth_session`. Here the session is the one a real WebAuthn assertion produced, and both routes
 * are also `stepUpMinutes = 15` — which a passkey sign-in satisfies by itself (`SessionEntity` sets
 * `last_step_up_at` when the session's methods include a strong factor). So the test also asserts the
 * console never shows its code-only step-up prompt: an ADMIN has no code to give it.
 *
 * <h2>How the ceremony runs</h2>
 * Exactly as in `passkey.spec.ts` (read its file comment): a Chromium virtual authenticator over CDP on a
 * second tab pointed at the API's configured WebAuthn origin (`NEXORA_WEBAUTHN_TEST_ORIGIN`, default
 * `http://localhost:3100`), whose document is served by `page.route`. Node does the HTTP, the browser does the
 * cryptography, and the resulting tokens become the console's session cookies. The ceremony helpers are
 * copied from that spec rather than shared, because it keeps them file-local and this item may only add
 * files; if a third spec needs them they belong in `helpers/`.
 *
 * <h2>The flow</h2>
 *   1. A fresh account is given ADMIN by the existing `grantRole` helper (the runbook's first-grant path).
 *   2. It enrols a passkey from its password-only session (the factor-enrolment carve-out), then signs that
 *      session out — so the session the console later uses cannot be the password-only one.
 *   3. It signs in again: password, then a WebAuthn assertion. `amr` must carry `webauthn`.
 *   4. In the console: suspend a plain test account, then reinstate it, each with a written reason.
 *   5. Grant that account MODERATOR (below ADMIN's ceiling, and not one of the two-person-approval roles
 *      `ApprovalService.requiresApproval` gates), then revoke it.
 *   6. `/audit`, filtered by action + subject + actor, shows each row with the reason as its justification.
 *
 * <h2>Audit action names</h2>
 * `admin.account.state-changed`, `admin.role.granted` and `admin.role.revoked`: the strings
 * `security/domain/AuditWriter.recordAccountStateChange` and `recordRoleChange` write, and the first three
 * entries of the audit screen's `KNOWN_ACTIONS`.
 *
 * <h2>Runs in the default suite</h2>
 * Like `passkey.spec.ts` it needs only the running API and database the rest of the suite already needs, and
 * the ceremony origin is one the local and CI API profiles already accept. It is Chromium-only because the
 * virtual authenticator is a CDP domain; the config has only a Chromium project, and the skip below keeps
 * that explicit if another project is ever added. Everything it writes is to accounts it created.
 */
const CEREMONY_ORIGIN = process.env.NEXORA_WEBAUTHN_TEST_ORIGIN ?? 'http://localhost:3100';

const CLIENT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'admin',
  'X-Nexora-App-Version': '0.1.0',
};

/** The confirm dialogue, the step-up prompt and the refusal notice all use U+2019; match either. */
const STEP_UP_HEADING = /Confirm it[’']s you/;
const NO_ACCESS = /You don[’']t have access to this section\./;

/** Each is at least `JUSTIFICATION_MIN` (20) characters, and distinct so an audit row can be matched to it. */
const SUSPEND_REASON = 'Passkey e2e: suspending a probe account to exercise state write.';
const REINSTATE_REASON = 'Passkey e2e: reinstating the probe account after the suspension.';
const GRANT_REASON = 'Passkey e2e: temporary grant to exercise the role-grant route.';
const REVOKE_REASON = 'Passkey e2e: removing the grant made a moment ago by this test.';

interface RegistrationOptions {
  challenge: string;
  rpId: string;
  rpName: string;
  userHandle: string;
  userName: string;
  userDisplayName: string;
  algorithms: number[];
  timeoutMs: number;
  excludeCredentials: string[];
  userVerification: string;
}

interface AssertionOptions {
  challenge: string;
  rpId: string;
  timeoutMs: number;
  allowCredentials: { id: string; transports: string[] }[];
  userVerification: string;
}

interface LoginResponse {
  status: string;
  tokens?: { accessToken?: string; refreshToken?: string };
  mfa?: { mfaTicket?: string; methods?: string[] };
}

async function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string; deviceId: string },
): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = {
    ...CLIENT_HEADERS,
    'X-Nexora-Device-Id': init.deviceId,
  };
  if (init.token) {
    headers.Authorization = `Bearer ${init.token}`;
  }
  const response = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

/** The `amr` claim, read without verifying the signature. Fine here: the server issued it. */
function readAmr(accessToken: string): string[] {
  const payload = accessToken.split('.')[1];
  if (!payload) {
    throw new Error('access token is not a JWT');
  }
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    amr?: string[];
  };
  return claims.amr ?? [];
}

/** As in `passkey.spec.ts`: UV supported *and* reported, because the API requires user verification. */
async function addVirtualAuthenticator(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** `navigator.credentials.create`, returned as the spec's `RegistrationResponseJSON`. */
async function createCredential(page: Page, options: RegistrationOptions): Promise<string> {
  return page.evaluate(async (opts) => {
    const fromB64u = (value: string): Uint8Array => {
      const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
      const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='));
      return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    };
    const toB64u = (buffer: ArrayBuffer): string =>
      btoa(String.fromCharCode(...new Uint8Array(buffer)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: fromB64u(opts.challenge),
        rp: { id: opts.rpId, name: opts.rpName },
        user: {
          id: fromB64u(opts.userHandle),
          name: opts.userName,
          displayName: opts.userDisplayName,
        },
        pubKeyCredParams: opts.algorithms.map((alg) => ({ type: 'public-key' as const, alg })),
        timeout: opts.timeoutMs,
        excludeCredentials: opts.excludeCredentials.map((id) => ({
          type: 'public-key' as const,
          id: fromB64u(id),
        })),
        authenticatorSelection: {
          userVerification: opts.userVerification as UserVerificationRequirement,
          residentKey: 'preferred',
        },
        attestation: 'none',
      },
    })) as PublicKeyCredential | null;
    if (!credential) {
      throw new Error('navigator.credentials.create returned null');
    }
    const response = credential.response as AuthenticatorAttestationResponse;
    return JSON.stringify({
      id: credential.id,
      rawId: toB64u(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(),
      response: {
        clientDataJSON: toB64u(response.clientDataJSON),
        attestationObject: toB64u(response.attestationObject),
        transports:
          typeof response.getTransports === 'function' ? response.getTransports() : ['internal'],
      },
    });
  }, options);
}

/** `navigator.credentials.get`, returned as the spec's `AuthenticationResponseJSON`. */
async function getAssertion(page: Page, options: AssertionOptions): Promise<string> {
  return page.evaluate(async (opts) => {
    const fromB64u = (value: string): Uint8Array => {
      const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
      const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='));
      return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    };
    const toB64u = (buffer: ArrayBuffer | null): string | null =>
      buffer
        ? btoa(String.fromCharCode(...new Uint8Array(buffer)))
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '')
        : null;
    const credential = (await navigator.credentials.get({
      publicKey: {
        challenge: fromB64u(opts.challenge),
        rpId: opts.rpId,
        timeout: opts.timeoutMs,
        allowCredentials: opts.allowCredentials.map((allowed) => ({
          type: 'public-key' as const,
          id: fromB64u(allowed.id),
        })),
        userVerification: opts.userVerification as UserVerificationRequirement,
      },
    })) as PublicKeyCredential | null;
    if (!credential) {
      throw new Error('navigator.credentials.get returned null');
    }
    const response = credential.response as AuthenticatorAssertionResponse;
    return JSON.stringify({
      id: credential.id,
      rawId: toB64u(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(),
      response: {
        clientDataJSON: toB64u(response.clientDataJSON),
        authenticatorData: toB64u(response.authenticatorData),
        signature: toB64u(response.signature),
        userHandle: toB64u(response.userHandle),
      },
    });
  }, options);
}

async function passwordSignIn(
  email: string,
  password: string,
  deviceId: string,
): Promise<LoginResponse> {
  clearRateLimits();
  const { status, json } = await call('/api/v1/auth/login', {
    method: 'POST',
    deviceId,
    body: { identifier: email, password },
  });
  expect(status, `login failed: ${JSON.stringify(json)}`).toBe(200);
  return json as LoginResponse;
}

/**
 * Opens a `ConfirmButton`'s dialogue and presses its confirm action — the pattern
 * `staff-invitations.spec.ts` uses. The trigger is matched exactly so "Grant role" cannot hit "Grant".
 */
async function confirm(page: Page, trigger: string, action: string): Promise<void> {
  await page.getByRole('button', { name: trigger, exact: true }).first().click();
  const dialog = page.getByRole('dialog').filter({ visible: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: action, exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
}

/** The console's success notice for an action (`Feedback`, `role="status"`). */
function notice(page: Page, text: string | RegExp) {
  return page.getByRole('status').filter({ hasText: text });
}

/** Opens `/audit` with exact filters and returns the entry rows for `action`. */
async function auditRows(page: Page, action: string, subject: string, actor: string) {
  const query = new URLSearchParams({ action, targetUserId: subject, actorId: actor });
  await page.goto(`/audit?${query.toString()}`);
  await expect(page.getByRole('heading', { name: 'Audit trail', level: 1 })).toBeVisible();
  await expect(page.getByText(NO_ACCESS)).toHaveCount(0);
  // Rows render the action in a <code>; the page's datalist <option>s are not list items.
  return page.getByRole('listitem').filter({ has: page.locator('code', { hasText: action }) });
}

test.describe('passkey-backed admin writes', () => {
  // The virtual authenticator is a Chrome DevTools Protocol domain; no other engine has it.
  test.skip(({ browserName }) => browserName !== 'chromium', 'CDP WebAuthn is Chromium-only');

  // One admin session and one subject account flow through every step; a later step is meaningless if an
  // earlier one failed, so serial mode stops the file at the first failure.
  test.describe.configure({ mode: 'serial' });

  let context: BrowserContext;
  let page: Page;
  let admin: StaffAccount;
  let subject: StaffAccount;

  test.beforeAll(async ({ browser, baseURL }) => {
    // Two registrations (each waits for a verification mail) plus two ceremonies.
    test.setTimeout(180_000);
    context = await browser.newContext();
    page = await context.newPage();
    const deviceId = `e2e-pkp-${Date.now()}`;
    const created = await createAccount('cspkp');
    admin = created.account;
    const enrolmentToken = created.accessToken;
    grantRole(admin, 'ADMIN');
    ({ account: subject } = await createAccount('cspks'));
    // Before the passkey the role is refused on its own route: a password alone is not a staff factor.
    const refused = await call(`/api/v1/admin/users/${subject.userId}`, {
      token: enrolmentToken,
      deviceId,
    });
    expect(refused.status, 'a password-only ADMIN must be refused').toBe(403);

    // ---- a same-origin host for the ceremony (see passkey.spec.ts) ------------------------------
    const host = await context.newPage();
    await host.route(`${CEREMONY_ORIGIN}/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html lang="en"><title>WebAuthn host</title><body></body></html>',
      }),
    );
    await host.goto(`${CEREMONY_ORIGIN}/webauthn-host`);
    await addVirtualAuthenticator(host);

    // ---- enrol from the password-only session -----------------------------------------------------
    const options = await call('/api/v1/auth/webauthn/registration/options', {
      method: 'POST',
      token: enrolmentToken,
      deviceId,
    });
    expect(options.status, `registration options: ${JSON.stringify(options.json)}`).toBe(200);
    const registered = await call('/api/v1/auth/webauthn/registration', {
      method: 'POST',
      token: enrolmentToken,
      deviceId,
      body: {
        response: await createCredential(host, options.json as RegistrationOptions),
        label: 'Virtual authenticator (privileged e2e)',
      },
    });
    expect(registered.status, `enrolment failed: ${JSON.stringify(registered.json)}`).toBe(201);

    // ---- sign that session out --------------------------------------------------------------------
    // `/auth/logout` carries the enrolment carve-out, so a password-only staff session can always end.
    const signedOut = await call('/api/v1/auth/logout', {
      method: 'POST',
      token: enrolmentToken,
      deviceId,
    });
    expect(signedOut.status, `logout failed: ${JSON.stringify(signedOut.json)}`).toBe(204);
    // The session row is checked on every request, so the token is dead now rather than at expiry.
    const afterLogout = await call('/api/v1/users/me', { token: enrolmentToken, deviceId });
    expect(afterLogout.status, 'a signed-out session must not authenticate').toBe(401);

    // ---- sign in with the passkey -----------------------------------------------------------------
    const first = await passwordSignIn(admin.email, admin.password, deviceId);
    expect(first.status, 'a key makes the password step a first step').toBe('MFA_REQUIRED');
    expect(first.mfa?.methods).toContain('webauthn');
    const ticket = first.mfa?.mfaTicket;
    expect(ticket).toBeTruthy();
    const assertionOptions = await call('/api/v1/auth/webauthn/assertion/options', {
      method: 'POST',
      deviceId,
      body: { mfaTicket: ticket },
    });
    expect(assertionOptions.status).toBe(200);
    const completed = await call('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      deviceId,
      body: {
        mfaTicket: ticket,
        response: await getAssertion(host, assertionOptions.json as AssertionOptions),
      },
    });
    expect(completed.status, `assertion failed: ${JSON.stringify(completed.json)}`).toBe(200);
    const login = completed.json as LoginResponse;
    expect(login.status).toBe('AUTHENTICATED');
    const tokens = login.tokens;
    expect(tokens?.accessToken && tokens.refreshToken).toBeTruthy();
    expect(readAmr(tokens!.accessToken!)).toEqual(expect.arrayContaining(['pwd', 'webauthn']));
    await host.close();

    // ---- hand the session to the console (cookie names from lib/session.ts, lib/edge-core.ts) ------
    const url = baseURL ?? 'http://localhost:3201';
    await context.addCookies(
      [
        { name: 'nxs_at', value: tokens!.accessToken! },
        { name: 'nxs_rt', value: tokens!.refreshToken! },
        { name: 'nx_did', value: deviceId },
      ].map((cookie) => ({ ...cookie, url, httpOnly: true, sameSite: 'Strict' as const })),
    );
    await page.goto('/');
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test('the admin suspends and then reinstates an account', async () => {
    await page.goto(`/users/${subject.userId}`);
    await expect(page.getByRole('heading', { name: `@${subject.handle}`, level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Account actions' })).toBeVisible();
    // Suspend. The confirm stays disabled until a state is chosen and the reason is long enough.
    await page.getByRole('radio', { name: /^Suspend\b/ }).check();
    await page.locator('#state-reason').fill(SUSPEND_REASON);
    await confirm(page, 'Apply Suspended', `Suspend @${subject.handle}`);
    await expect(notice(page, 'Account moved to SUSPENDED.')).toBeVisible();
    await expect(page.getByText('No live sessions.', { exact: true })).toBeVisible();
    // The passkey sign-in opened the step-up window, so the code-only prompt must never appear.
    await expect(page.getByText(STEP_UP_HEADING)).toHaveCount(0);
    // The page re-renders from the server: the form now offers the way back.
    await expect(page.getByRole('radio', { name: /^Reinstate\b/ })).toBeVisible();
    // Reinstate.
    await page.getByRole('radio', { name: /^Reinstate\b/ }).check();
    await page.locator('#state-reason').fill(REINSTATE_REASON);
    await confirm(page, 'Apply Active', `Reinstate @${subject.handle}`);
    await expect(notice(page, 'Account moved to ACTIVE.')).toBeVisible();
    await expect(page.getByText(STEP_UP_HEADING)).toHaveCount(0);
    await expect(page.getByRole('radio', { name: /^Suspend\b/ })).toBeVisible();
  });

  test('the admin grants a role and then revokes it', async () => {
    await page.goto(`/users/${subject.userId}`);
    await expect(page.getByRole('heading', { name: 'Grant a role' })).toBeVisible();
    // Grant, with no expiry (permitted; the server logs it for the access review).
    await page.getByLabel('Role', { exact: true }).selectOption('MODERATOR');
    await page.locator('#grant-justification').fill(GRANT_REASON);
    await confirm(page, 'Grant role', 'Grant');
    await expect(notice(page, /^Granted MODERATOR with no expiry\./)).toBeVisible();
    await expect(page.getByText(STEP_UP_HEADING)).toHaveCount(0);
    // The grant is listed, active, with its justification. The raw enum is unique on the page by design.
    await expect(page.getByText('MODERATOR', { exact: true })).toBeVisible();
    // Revoke. Only an active, non-USER grant has a "Revoke…" disclosure, so there is exactly one.
    await page.getByText('Revoke…', { exact: true }).click();
    await page.locator('textarea[id^="revoke-"]').fill(REVOKE_REASON);
    await confirm(page, 'Revoke role', 'Revoke');
    await expect(notice(page, /^Revoked MODERATOR\./)).toBeVisible();
    // Nothing active is left to revoke.
    await expect(page.getByText('Revoke…', { exact: true })).toHaveCount(0);
  });

  test('the audit trail records each write against the admin, with its reason', async () => {
    const stateRows = await auditRows(
      page,
      'admin.account.state-changed',
      subject.userId,
      admin.userId,
    );
    await expect(stateRows).toHaveCount(2);
    // Newest first: the reinstatement, then the suspension. before/after are rendered as JSON.
    await expect(stateRows.nth(0)).toContainText(REINSTATE_REASON);
    await expect(stateRows.nth(0)).toContainText('{"state":"ACTIVE"}');
    await expect(stateRows.nth(1)).toContainText(SUSPEND_REASON);
    await expect(stateRows.nth(1)).toContainText('{"state":"SUSPENDED"}');
    for (const row of [stateRows.nth(0), stateRows.nth(1)]) {
      await expect(row).toContainText('allowed');
      await expect(row).toContainText(/\(.*\bADMIN\b.*\)/);
    }
    const granted = await auditRows(page, 'admin.role.granted', subject.userId, admin.userId);
    await expect(granted).toHaveCount(1);
    await expect(granted.first()).toContainText(GRANT_REASON);
    await expect(granted.first()).toContainText('"role":"MODERATOR"');
    await expect(granted.first()).toContainText(/\(.*\bADMIN\b.*\)/);
    const revoked = await auditRows(page, 'admin.role.revoked', subject.userId, admin.userId);
    await expect(revoked).toHaveCount(1);
    await expect(revoked.first()).toContainText(REVOKE_REASON);
    await expect(revoked.first()).toContainText('"role":"MODERATOR"');
    await expect(revoked.first()).toContainText(/\(.*\bADMIN\b.*\)/);
  });

  test('the real passkey admin rejects, approves and revokes an exact synthetic page badge', async () => {
    test.setTimeout(120_000);
    const creator = await createAccount('cspvpg');
    grantRole(creator.account, 'CREATOR');
    const deviceId = `e2e-verification-${Date.now()}`;
    const token = creator.accessToken;
    const slug = `v-${creator.account.handle.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const name = `Synthetic page ${creator.account.handle}`;
    const created = await call('/api/v1/pages', {
      method: 'POST',
      token,
      deviceId,
      body: { slug, name, category: 'Creator' },
    });
    expect(created.status).toBe(201);
    const pageId = (created.json as { id: string }).id;
    expect(
      (
        await call(`/api/v1/pages/${pageId}/state`, {
          method: 'POST',
          token,
          deviceId,
          body: { state: 'PUBLISHED' },
        })
      ).status,
    ).toBe(200);
    async function request() {
      const result = await call(`/api/v1/pages/${pageId}/verification`, {
        method: 'POST',
        token,
        deviceId,
        body: { evidence: ['Synthetic reference'] },
      });
      expect(result.status).toBe(201);
      return (result.json as { id: string }).id;
    }
    const first = await request();
    await page.goto('/page-verifications');
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible();
    await row.getByText('Decide', { exact: true }).click();
    const note = 'Synthetic requester-facing rejection note';
    const audit = 'Synthetic internal audit justification for rejecting fixture page';
    await row.getByLabel(/Note to the page/).fill(note);
    await row.getByLabel(/Audit justification/).fill(audit);
    await row.getByRole('button', { name: 'Reject', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(row.getByRole('status')).toContainText('Rejected.');
    const firstHistory = await call(`/api/v1/pages/${pageId}/verification`, { token, deviceId });
    expect(firstHistory.status).toBe(200);
    expect(
      (firstHistory.json as { id: string; state: string; decisionNote?: string }[]).find(
        (value) => value.id === first,
      ),
    ).toMatchObject({ state: 'REJECTED', decisionNote: note });
    expect(JSON.stringify(firstHistory.json)).not.toContain(audit);
    const second = await request();
    await row.getByRole('button', { name: 'Refresh queue' }).click();
    await expect(row).toBeVisible();
    await row.getByText('Decide', { exact: true }).click();
    await row
      .getByLabel(/Audit justification/)
      .fill('Synthetic internal audit reason for approval of fixture');
    await row.getByRole('button', { name: 'Approve', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Approve and badge', exact: true })
      .click();
    await expect(row.getByRole('status')).toContainText('Approved.');
    const verified = await call(`/api/v1/pages/${pageId}`, { token, deviceId });
    expect(verified.status).toBe(200);
    expect(verified.json).toMatchObject({ id: pageId, verified: true });
    const history = await call(`/api/v1/pages/${pageId}/verification`, { token, deviceId });
    expect(history.status).toBe(200);
    expect(
      (history.json as { id: string; state: string }[]).find((value) => value.id === second),
    ).toMatchObject({ state: 'APPROVED' });
    await page.getByLabel('Page slug').fill(slug);
    await page.getByRole('button', { name: 'Look up' }).click();
    await page
      .locator('#revoke-justification')
      .fill('Synthetic internal audit reason for revoking fixture badge');
    await page.getByRole('button', { name: 'Revoke badge' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Badge revoked.' })).toBeVisible();
    const revoked = await call(`/api/v1/pages/${pageId}`, { token, deviceId });
    expect(revoked.status).toBe(200);
    expect(revoked.json).toMatchObject({ id: pageId, verified: false });
    await expect(page.getByText(STEP_UP_HEADING)).toHaveCount(0);
  });
  test('a passkey admin requests and withdraws a synthetic ban without changing account state', async () => {
    test.setTimeout(90_000);
    const reason = 'Synthetic approval-only ban request: never execute the ban.';
    const note = 'Synthetic withdrawal before another reviewer decides.';
    await page.goto(`/approvals?targetUserId=${subject.userId}`);
    await page.getByLabel(/Reason \(at least/).fill(reason);
    await confirm(page, 'Request ban', 'Send request');
    await expect(
      notice(page, 'Requested. Nothing changes until a second person approves it.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request ban', exact: true })).toBeDisabled();
    async function staffRead(path: string) {
      const cookies = await context.cookies();
      const token = cookies.find((cookie) => cookie.name === 'nxs_at')?.value;
      const deviceId = cookies.find((cookie) => cookie.name === 'nx_did')?.value;
      expect(token && deviceId).toBeTruthy();
      const response = await call(path, { token, deviceId: deviceId! });
      expect(response.status).toBe(200);
      return response.json;
    }
    const queue = (await staffRead(
      `/api/v1/admin/approvals?targetUserId=${subject.userId}&status=PENDING`,
    )) as {
      items: {
        id: string;
        requesterId: string;
        targetUserId: string;
        status: string;
        action: string;
        justification: string;
        executedAt?: string;
      }[];
    };
    const request = queue.items.find((entry) => entry.justification === reason);
    expect(request).toMatchObject({
      requesterId: admin.userId,
      targetUserId: subject.userId,
      status: 'PENDING',
      action: 'ACCOUNT_BAN',
    });
    expect(request?.executedAt).toBeFalsy();
    const before = await staffRead(`/api/v1/admin/users/${subject.userId}`);
    expect(before).toMatchObject({ account: { state: 'ACTIVE' } });
    await page.getByRole('button', { name: 'Refresh current requests' }).click();
    const row = page.getByRole('listitem').filter({ hasText: reason });
    await expect(row).toBeVisible();
    await row.getByText('Withdraw', { exact: true }).click();
    await row.getByLabel(/Why you are withdrawing it/).fill(note);
    await row.getByRole('button', { name: 'Cancel my request' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Cancel request', exact: true })
      .click();
    await expect(row.getByRole('status')).toContainText('Cancelled. Nothing was changed.');
    await expect(row.getByRole('button', { name: 'Cancel my request' })).toBeDisabled();
    const withdrawn = await staffRead(`/api/v1/admin/approvals/${request!.id}`);
    expect(withdrawn).toMatchObject({
      id: request!.id,
      status: 'CANCELLED',
      decisionNote: note,
      targetUserId: subject.userId,
    });
    expect((withdrawn as { executedAt?: string }).executedAt).toBeFalsy();
    expect(await staffRead(`/api/v1/admin/users/${subject.userId}`)).toMatchObject({
      account: { state: 'ACTIVE' },
    });
    await expect(page.getByText(STEP_UP_HEADING)).toHaveCount(0);
  });
});
