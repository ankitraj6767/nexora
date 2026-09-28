import { test, expect, type Page } from '@playwright/test';
import { API_URL, clearRateLimits, createAccount, grantRole, sql } from './helpers/staff';

/**
 * A real passkey for a `TRUST_SAFETY_ADMIN`, then one write that only a passkey-backed session may make.
 *
 * <h2>Why this exists next to `transparency.spec.ts`</h2>
 * `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` are refused on every route unless the session's `amr`
 * holds `webauthn` (`AuthorizationInterceptor.checkStaffMfa`). The other console specs stand that factor
 * in with an `UPDATE auth_session`, which tests everything *after* the ceremony. This one runs the ceremony
 * itself: a Chromium virtual authenticator (CDP `WebAuthn.addVirtualAuthenticator`, CTAP2, internal
 * transport, resident key, user verification) generates a real key pair and real ES256 signatures, and the
 * API verifies them. Nothing is stubbed; if registration or assertion verification is wrong, this fails.
 *
 * <h2>Where the ceremony runs</h2>
 * The console has no WebAuthn client (see `step-up-actions.ts`), and the API only accepts ceremonies from its
 * configured origins (`nexora.webauthn.origins`, locally `http://localhost:3000,3100`, the web app). The
 * console's own port is not one of them, and the API must not be reconfigured for a test. So a second tab
 * is pointed at `http://localhost:3100` with the document served by `page.route` — an empty same-origin host
 * for `navigator.credentials`, which needs neither the web app running nor any API change. Node does the
 * HTTP; the browser does the cryptography. The resulting tokens are then handed to the console as its own
 * session cookies, with the same device id the ceremony was bound to, and everything after that is the
 * console and the API behaving as they do for any staff session.
 *
 * <h2>The write</h2>
 * Generating a transparency-report draft (`admin:transparency-report:write`, TRUST_SAFETY_ADMIN and up).
 * A draft is private to staff, so it is safe against a shared development API; publishing is not done.
 */

const CEREMONY_ORIGIN = process.env.NEXORA_WEBAUTHN_TEST_ORIGIN ?? 'http://localhost:3100';

const CLIENT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'admin',
  'X-Nexora-App-Version': '0.1.0',
};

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

/**
 * A virtual authenticator on `page`. User verification must be both supported and reported, because the API
 * runs with `require-user-verification: true`; getting that wrong looks like a broken server.
 */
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

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

test.describe('passkey-backed staff session', () => {
  test('a trust & safety admin enrols a passkey, signs in with it and generates a report draft', async ({
    page,
    context,
    baseURL,
  }) => {
    test.slow();
    // Matches the console's own `SAFE_DEVICE_ID`; the MFA ticket and the session are bound to it.
    const deviceId = `e2e-pk-${Date.now()}`;

    const { account, accessToken } = await createAccount('cspk');
    grantRole(account, 'TRUST_SAFETY_ADMIN');

    // Before the passkey, the role is refused on its own route: a password alone is not a staff factor.
    const refused = await call('/api/v1/admin/transparency-reports?limit=1', {
      token: accessToken,
      deviceId,
    });
    expect(refused.status, 'a password-only T&S admin must be refused').toBe(403);

    // ---- a same-origin host for the ceremony (see the file comment) -----------------------------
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

    // ---- enrol: the factor-enrolment carve-out lets a password-only staff session register a key --
    const options = await call('/api/v1/auth/webauthn/registration/options', {
      method: 'POST',
      token: accessToken,
      deviceId,
    });
    expect(options.status, `registration options: ${JSON.stringify(options.json)}`).toBe(200);
    const registrationOptions = options.json as RegistrationOptions;
    expect(registrationOptions.userVerification).toBe('required');

    const registered = await call('/api/v1/auth/webauthn/registration', {
      method: 'POST',
      token: accessToken,
      deviceId,
      body: {
        response: await createCredential(host, registrationOptions),
        label: 'Virtual authenticator (console e2e)',
      },
    });
    expect(registered.status, `enrolment failed: ${JSON.stringify(registered.json)}`).toBe(201);
    expect((registered.json as { userVerificationCapable: boolean }).userVerificationCapable).toBe(
      true,
    );
    expect(
      sql(`SELECT count(*) FROM auth_webauthn_credential WHERE user_id = '${account.userId}'`),
    ).toBe('1');

    // ---- sign in with it ---------------------------------------------------------------------------
    const first = await passwordSignIn(account.email, account.password, deviceId);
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

    // ---- hand the session to the console ----------------------------------------------------------
    // The cookie names and attributes `lib/session.ts` and `lib/edge-core.ts` write for a real sign-in.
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

    // ---- the passkey-gated write ------------------------------------------------------------------
    await page.goto('/transparency-reports');
    await expect(
      page.getByRole('heading', { name: 'Transparency reports', level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(/You don[’']t have access to this section\./)).toHaveCount(0);

    // Last calendar month, UTC: always a finished period.
    const today = new Date();
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
    await page.getByLabel('First day', { exact: true }).fill(utcDay(start));
    await page.getByLabel('Last day', { exact: true }).fill(utcDay(end));
    await page.getByRole('button', { name: 'Generate draft' }).click();

    // The form reports the draft, then routes to its page; either may be what is on screen by now.
    await expect(
      page
        .getByText(`Draft generated for ${utcDay(start)} to ${utcDay(end)}.`)
        .or(page.getByRole('heading', { name: /^Transparency report: /, level: 1 })),
    ).toBeVisible({ timeout: 20_000 });

    // The draft is on the server, attributed to this admin: the write happened, not just a render.
    expect(
      sql(
        `SELECT count(*) FROM moderation_transparency_report
         WHERE generated_by = '${account.userId}' AND status = 'DRAFT'
           AND period_start = '${utcDay(start)}' AND period_end = '${utcDay(end)}'`,
      ),
    ).toBe('1');
  });
});
