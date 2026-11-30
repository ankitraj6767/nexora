import { test, expect, type Page } from '@playwright/test';
import {
  createVerifiedAccount,
  clearRateLimits,
  API_URL,
  type TestAccount,
} from './helpers/account';

/**
 * Passwordless "Sign in with a passkey" (`POST /auth/webauthn/login/options`, then `/login`), with a virtual
 * authenticator and real cryptography.
 *
 * Chrome's CDP virtual authenticator (`WebAuthn.addVirtualAuthenticator`) with `hasResidentKey` stores the
 * credential as discoverable, which is what enrolment asks for (`residentKey: preferred`) and what this flow needs:
 * the sign-in options carry an empty `allowCredentials`, so the authenticator has to find its own passkey and hand
 * back the user handle that names the account.
 *
 * Two layers, as in `passkey.spec.ts`. The API tests drive the ceremony from Node with the page as the same-origin
 * host for `navigator.credentials`, and pin the contract: `amr` is exactly `["webauthn"]`, the nonce is single-use,
 * and an unknown credential gets the same answer as any other refusal. The UI test clicks the real button on
 * `/login` and proves the BFF puts the session into httpOnly cookies.
 *
 * Skipped, not failed, on a deployment whose `/meta/config` does not report `capabilities.passkeySignIn`.
 */

const CLIENT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'web',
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
  residentKey?: string;
}

interface AssertionOptions {
  challenge: string;
  rpId: string;
  timeoutMs: number;
  allowCredentials: { id: string; transports: string[] }[];
  userVerification: string;
}

async function api(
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

async function passkeySignInAvailable(): Promise<boolean> {
  const response = await fetch(`${API_URL}/api/v1/meta/config`, { headers: CLIENT_HEADERS });
  if (!response.ok) {
    return false;
  }
  const config = (await response.json()) as { capabilities?: { passkeySignIn?: boolean } };
  return Boolean(config.capabilities?.passkeySignIn);
}

async function addVirtualAuthenticator(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      // Discoverable credentials, and user verification: the sign-in ceremony requires UV whatever the
      // deployment's require-user-verification says, so an authenticator without it is correctly refused.
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** `navigator.credentials.create` in the page, returning `RegistrationResponseJSON`. */
async function createCredential(page: Page, options: RegistrationOptions): Promise<string> {
  return page.evaluate(async (opts) => {
    const fromB64u = (value: string): Uint8Array => {
      const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
      return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    };
    const toB64u = (buffer: ArrayBuffer): string => {
      let binary = '';
      for (const byte of new Uint8Array(buffer)) {
        binary += String.fromCharCode(byte);
      }
      return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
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
          residentKey: (opts.residentKey ?? 'preferred') as ResidentKeyRequirement,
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

/**
 * `navigator.credentials.get` with the server's (empty) allow-list, returning `AuthenticationResponseJSON`.
 *
 * `rawIdOverride` replaces the credential id the authenticator reported, to present a well-formed assertion for a
 * credential the server does not hold.
 */
async function getAssertion(
  page: Page,
  options: AssertionOptions,
  rawIdOverride?: string,
): Promise<string> {
  return page.evaluate(
    async ({ opts, override }) => {
      const fromB64u = (value: string): Uint8Array => {
        const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
        return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
      };
      const toB64u = (buffer: ArrayBuffer | null): string | null => {
        if (!buffer) {
          return null;
        }
        let binary = '';
        for (const byte of new Uint8Array(buffer)) {
          binary += String.fromCharCode(byte);
        }
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      };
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
      const id = override ?? credential.id;
      return JSON.stringify({
        id,
        rawId: override ?? toB64u(credential.rawId),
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
    },
    { opts: options, override: rawIdOverride },
  );
}

/** A fresh account with one discoverable passkey on the page's virtual authenticator. */
async function accountWithPasskey(
  page: Page,
  prefix: string,
  deviceId: string,
): Promise<{ account: TestAccount; credentialId: string; token: string }> {
  const account = await createVerifiedAccount(prefix);
  clearRateLimits();
  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    deviceId,
    body: { identifier: account.email, password: account.password },
  });
  expect(login.status, `password sign-in failed: ${JSON.stringify(login.json)}`).toBe(200);
  const token = (login.json as { tokens?: { accessToken?: string } }).tokens?.accessToken;
  expect(token, 'a fresh account signs in with its password alone').toBeTruthy();

  const options = await api('/api/v1/auth/webauthn/registration/options', {
    method: 'POST',
    token: token!,
    deviceId,
  });
  expect(options.status).toBe(200);
  const registrationOptions = options.json as RegistrationOptions;
  expect(registrationOptions.residentKey, 'enrolment asks for a discoverable credential').toBe(
    'preferred',
  );

  const attestation = await createCredential(page, registrationOptions);
  const registered = await api('/api/v1/auth/webauthn/registration', {
    method: 'POST',
    token: token!,
    deviceId,
    body: { response: attestation, label: 'Virtual passkey' },
  });
  expect(registered.status, `enrolment failed: ${JSON.stringify(registered.json)}`).toBe(201);
  const credentialId = (registered.json as { id: string }).id;
  return { account, credentialId, token: token! };
}

async function signInOptions(deviceId: string): Promise<AssertionOptions> {
  const response = await api('/api/v1/auth/webauthn/login/options', { method: 'POST', deviceId });
  expect(response.status, `options failed: ${JSON.stringify(response.json)}`).toBe(200);
  return response.json as AssertionOptions;
}

test.describe('passwordless passkey sign-in', () => {
  test.beforeEach(async () => {
    test.skip(!(await passkeySignInAvailable()), 'capabilities.passkeySignIn is off on this API');
    clearRateLimits();
  });

  test('a discoverable passkey alone signs in, with amr exactly ["webauthn"]', async ({ page }) => {
    const deviceId = `pkl-${Date.now()}`;
    await page.goto('/login');
    await addVirtualAuthenticator(page);
    await accountWithPasskey(page, 'pkl', deviceId);

    const options = await signInOptions(deviceId);
    expect(options.allowCredentials, 'nobody is identified yet, so nothing is named').toEqual([]);
    expect(options.userVerification).toBe('required');

    const assertion = await getAssertion(page, options);
    const completed = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId,
      body: { response: assertion },
    });
    expect(completed.status, `sign-in failed: ${JSON.stringify(completed.json)}`).toBe(200);
    const login = completed.json as { status: string; tokens?: { accessToken?: string } };
    expect(login.status).toBe('AUTHENTICATED');
    expect(readAmr(login.tokens!.accessToken!)).toEqual(['webauthn']);
  });

  test('the challenge is single-use: the same signed response cannot sign in twice', async ({
    page,
  }) => {
    const deviceId = `pklr-${Date.now()}`;
    await page.goto('/login');
    await addVirtualAuthenticator(page);
    await accountWithPasskey(page, 'pklr', deviceId);

    const assertion = await getAssertion(page, await signInOptions(deviceId));
    const first = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId,
      body: { response: assertion },
    });
    expect(first.status).toBe(200);

    const replay = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId,
      body: { response: assertion },
    });
    expect(replay.status).toBe(401);
    expect((replay.json as { error?: { code?: string } }).error?.code).toBe('PASSKEY_NOT_ACCEPTED');
  });

  test('an unknown credential gets the same answer as any other refusal', async ({ page }) => {
    const deviceId = `pklu-${Date.now()}`;
    await page.goto('/login');
    await addVirtualAuthenticator(page);
    await accountWithPasskey(page, 'pklu', deviceId);

    // A genuine signature over a live challenge, presented under a credential id nobody enrolled.
    const unknownId = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    const unknown = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId,
      body: { response: await getAssertion(page, await signInOptions(deviceId), unknownId) },
    });

    // A well-formed response against a challenge that was never issued.
    const signed = JSON.parse(await getAssertion(page, await signInOptions(deviceId))) as {
      response: { clientDataJSON: string };
    };
    const clientData = JSON.parse(
      Buffer.from(signed.response.clientDataJSON, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    clientData.challenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      'base64url',
    );
    signed.response.clientDataJSON = Buffer.from(JSON.stringify(clientData)).toString('base64url');
    const neverIssued = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId,
      body: { response: JSON.stringify(signed) },
    });

    expect(unknown.status).toBe(401);
    expect(neverIssued.status).toBe(401);
    const unknownError = (unknown.json as { error: { code: string; message: string } }).error;
    const neverIssuedError = (neverIssued.json as { error: { code: string; message: string } })
      .error;
    expect(unknownError.code).toBe('PASSKEY_NOT_ACCEPTED');
    expect(unknownError.code).toBe(neverIssuedError.code);
    expect(unknownError.message).toBe(neverIssuedError.message);
  });

  test('a challenge started on one device cannot be answered from another', async ({ page }) => {
    const deviceId = `pkld-${Date.now()}`;
    await page.goto('/login');
    await addVirtualAuthenticator(page);
    await accountWithPasskey(page, 'pkld', deviceId);

    const assertion = await getAssertion(page, await signInOptions(deviceId));
    const elsewhere = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId: `${deviceId}-other`,
      body: { response: assertion },
    });
    expect(elsewhere.status).toBe(401);
    // Spent by the mismatched attempt, so the right device cannot redeem it afterwards either.
    const retried = await api('/api/v1/auth/webauthn/login', {
      method: 'POST',
      deviceId,
      body: { response: assertion },
    });
    expect(retried.status).toBe(401);
  });

  test('"Sign in with a passkey" on /login signs in through the BFF', async ({ page }) => {
    const deviceId = `pklui-${Date.now()}`;
    await page.goto('/login');
    await addVirtualAuthenticator(page);
    await accountWithPasskey(page, 'pklui', deviceId);

    // Isolate the explicit modal path from conditional autofill's race with the auto-present
    // virtual authenticator. Leave the real credentials.get, credential and BFF untouched.
    await page.addInitScript(() => {
      if (typeof PublicKeyCredential === 'function') {
        Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', {
          configurable: true,
          value: () => Promise.resolve(false),
        });
      }
    });
    // The session the BFF writes must come from the button, not from anything left behind.
    await page.context().clearCookies();
    await page.goto('/login');

    await expect(page.locator('#identifier')).toHaveAttribute('autocomplete', 'username webauthn');
    expect(
      await page.evaluate(() => ({
        modalSupported:
          typeof PublicKeyCredential === 'function' &&
          typeof navigator.credentials?.get === 'function',
        path: location.pathname,
      })),
    ).toEqual({ modalSupported: true, path: '/login' });
    const button = page.getByRole('button', { name: 'Sign in with a passkey' });
    await expect(button).toBeVisible();
    await button.click();

    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 });

    // httpOnly: the session cookie exists but page script cannot read it.
    const cookies = await page.context().cookies();
    const session = cookies.filter(
      (cookie) => cookie.httpOnly && (cookie.name === 'nx_at' || cookie.name === 'nx_rt'),
    );
    expect(session.length, 'the BFF stored both session tokens in httpOnly cookies').toBe(2);
    const visibleToScript = await page.evaluate(() => document.cookie);
    for (const cookie of session) {
      expect(visibleToScript).not.toContain(cookie.name);
    }

    // And it is a real session: a signed-in page renders instead of bouncing to /login.
    await page.goto('/settings');
    await expect(page).not.toHaveURL(/\/login/);
  });
});
