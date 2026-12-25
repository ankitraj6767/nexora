import { test, expect, type Page } from '@playwright/test';
import {
  createVerifiedAccount,
  signIn,
  clearRateLimits,
  API_URL,
  type TestAccount,
} from './helpers/account';

/**
 * The WebAuthn ceremony, end to end, with real cryptography.
 *
 * <h2>Why this test is in the browser suite and not the shell suite</h2>
 * `scripts/smoke-webauthn.sh` covers everything around the ceremony — the authorization
 * declarations, the challenge bookkeeping, the refusals, and the staff-factor gate. What it
 * structurally cannot do is produce a valid assertion: the signature comes from a private key
 * inside an authenticator, and there is deliberately no way to ask the server for one. That is the
 * whole mechanism.
 *
 * So the positive path needs an authenticator, and Chrome has one: a **virtual authenticator**
 * driven over CDP (`WebAuthn.addVirtualAuthenticator`). It generates a real key pair, produces real
 * COSE-encoded attestation and real ES256 signatures. Nothing here is stubbed — if the server's
 * verification is wrong, this test fails.
 *
 * <h2>What this test is not</h2>
 * Most tests here exercise the API directly and use the page as a same-origin host for
 * `navigator.credentials`; the security-settings test exercises the actual web UI,
 * because a ceremony is bound to an origin and `http://localhost:3100` is one of the origins the API
 * is configured to accept. The API-only HTTP calls are made from the test process rather than from the page,
 * which keeps CORS out of it entirely — the browser does the cryptography, Node does the transport.
 *
 * <h2>The assertion that matters</h2>
 * `amr` in the issued access token must contain `webauthn`. That single fact is what makes
 * `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` usable, because
 * `AuthorizationInterceptor.checkStaffMfa` refuses those roles on every route without it. Everything
 * else in this file is scaffolding around proving that one claim.
 */

const CLIENT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'web',
  'X-Nexora-App-Version': '0.1.0',
};

/**
 * A stable device id for the whole flow.
 *
 * The MFA ticket is bound to the device that passed the password step, so login and the assertion
 * that completes it must present the same value. Sending a different one is a case the shell suite
 * asserts is refused; sending none would make this test pass for the wrong reason.
 */
function deviceHeaders(deviceId: string): Record<string, string> {
  return { ...CLIENT_HEADERS, 'X-Nexora-Device-Id': deviceId };
}

// ---------------------------------------------------------------- base64url

function fromBase64Url(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}

/** The `amr` claim, read without verifying the signature. Fine here: the server issued it. */
function readAmr(accessToken: string): string[] {
  const parts = accessToken.split('.');
  const payload = parts[1];
  if (!payload) {
    throw new Error('access token is not a JWT');
  }
  const claims = JSON.parse(fromBase64Url(payload).toString('utf8')) as { amr?: string[] };
  return claims.amr ?? [];
}

// ---------------------------------------------------------------- API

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

async function api(
  path: string,
  init: { method?: string; body?: unknown; token?: string; deviceId: string },
): Promise<{ status: number; json: unknown }> {
  const headers = deviceHeaders(init.deviceId);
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

async function passwordSignIn(
  account: TestAccount,
  deviceId: string,
): Promise<{ status: string; accessToken?: string; mfaTicket?: string; methods?: string[] }> {
  clearRateLimits();
  const { status, json } = await api('/api/v1/auth/login', {
    method: 'POST',
    deviceId,
    body: { identifier: account.email, password: account.password },
  });
  expect(status, `login failed: ${JSON.stringify(json)}`).toBe(200);
  const body = json as {
    status: string;
    tokens?: { accessToken?: string };
    mfa?: { mfaTicket?: string; methods?: string[] };
  };
  return {
    status: body.status,
    accessToken: body.tokens?.accessToken,
    mfaTicket: body.mfa?.mfaTicket,
    methods: body.mfa?.methods,
  };
}

// ---------------------------------------------------------------- virtual authenticator

/**
 * Attaches a virtual authenticator to the page.
 *
 * `hasUserVerification` and `isUserVerified` are both required: the server is configured with
 * `require-user-verification: true`, so an authenticator that cannot verify the user — or can but
 * reports that it did not — produces an assertion the server correctly refuses. Getting this wrong
 * looks like a broken server rather than a mis-set-up test, which is why it is spelled out.
 */
async function addVirtualAuthenticator(page: Page): Promise<{ authenticatorId: string }> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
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
  return { authenticatorId };
}

/**
 * Runs `navigator.credentials.create` in the page and returns the spec's
 * `RegistrationResponseJSON`.
 *
 * The JSON is assembled by hand rather than via `PublicKeyCredential.toJSON()`. `toJSON()` is newer
 * than some of the browsers this repo's Playwright pins, and a test that silently skips because a
 * method is missing is worse than one that is explicit about the shape it sends. The shape below is
 * exactly what `webauthn4j.parseRegistrationResponseJSON` reads.
 */
async function createCredential(page: Page, options: RegistrationOptions): Promise<string> {
  return page.evaluate(async (opts) => {
    const b64uToBytes = (value: string): Uint8Array => {
      const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
      const binary = atob(padded);
      return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    };
    const bytesToB64u = (buffer: ArrayBuffer): string => {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (const byte of bytes) {
        binary += String.fromCharCode(byte);
      }
      return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };

    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: b64uToBytes(opts.challenge),
        rp: { id: opts.rpId, name: opts.rpName },
        user: {
          id: b64uToBytes(opts.userHandle),
          name: opts.userName,
          displayName: opts.userDisplayName,
        },
        pubKeyCredParams: opts.algorithms.map((alg) => ({ type: 'public-key' as const, alg })),
        timeout: opts.timeoutMs,
        excludeCredentials: opts.excludeCredentials.map((id) => ({
          type: 'public-key' as const,
          id: b64uToBytes(id),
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
      rawId: bytesToB64u(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(),
      response: {
        clientDataJSON: bytesToB64u(response.clientDataJSON),
        attestationObject: bytesToB64u(response.attestationObject),
        transports:
          typeof response.getTransports === 'function' ? response.getTransports() : ['internal'],
      },
    });
  }, options);
}

/** Runs `navigator.credentials.get` and returns the spec's `AuthenticationResponseJSON`. */
async function getAssertion(page: Page, options: AssertionOptions): Promise<string> {
  return page.evaluate(async (opts) => {
    const b64uToBytes = (value: string): Uint8Array => {
      const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
      const binary = atob(padded);
      return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    };
    const bytesToB64u = (buffer: ArrayBuffer | null): string | null => {
      if (!buffer) {
        return null;
      }
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (const byte of bytes) {
        binary += String.fromCharCode(byte);
      }
      return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };

    const credential = (await navigator.credentials.get({
      publicKey: {
        challenge: b64uToBytes(opts.challenge),
        rpId: opts.rpId,
        timeout: opts.timeoutMs,
        allowCredentials: opts.allowCredentials.map((allowed) => ({
          type: 'public-key' as const,
          id: b64uToBytes(allowed.id),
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
      rawId: bytesToB64u(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(),
      response: {
        clientDataJSON: bytesToB64u(response.clientDataJSON),
        authenticatorData: bytesToB64u(response.authenticatorData),
        signature: bytesToB64u(response.signature),
        userHandle: bytesToB64u(response.userHandle),
      },
    });
  }, options);
}

// ---------------------------------------------------------------- tests

test.describe('WebAuthn ceremony', () => {
  test('security settings add and remove a passkey with a synthetic virtual authenticator', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('pkui');
    await signIn(page, account);
    await page.goto('/settings/security');
    await addVirtualAuthenticator(page);
    const section = page.getByRole('region', { name: 'Passkeys' });
    const name = section.getByLabel(/^Name/);
    const label = 'Synthetic virtual authenticator';
    await name.fill(label);
    await section.getByRole('button', { name: 'Add a passkey' }).click();
    await expect(section.getByRole('status')).toContainText('Passkey added.');
    await expect(section.getByText(label, { exact: true })).toBeVisible();
    await section.getByRole('button', { name: `Remove ${label}` }).click();
    await expect(
      section.getByText('Removing this passkey takes away that way of signing in to your account.'),
    ).toBeVisible();
    await section.getByRole('button', { name: 'Confirm removal' }).click();
    await expect(section.getByRole('status')).toContainText('Passkey removed.');
    await expect(section.getByText(label, { exact: true })).toHaveCount(0);
  });

  test('enrols a passkey and signs in with it, putting webauthn into amr', async ({ page }) => {
    const deviceId = `pk-${Date.now()}`;
    const account = await createVerifiedAccount('pk');

    // The ceremony is origin-bound, so the page has to be on an origin the API accepts. Any route
    // will do; /login is guaranteed to render without a session.
    await page.goto('/login');
    await addVirtualAuthenticator(page);

    const first = await passwordSignIn(account, deviceId);
    expect(first.status, 'a fresh account has no second factor').toBe('AUTHENTICATED');
    const token = first.accessToken;
    expect(token).toBeTruthy();
    expect(readAmr(token!), 'password-only sign-in').toEqual(['pwd']);

    // ---- enrol -----------------------------------------------------------
    const optionsResponse = await api('/api/v1/auth/webauthn/registration/options', {
      method: 'POST',
      token,
      deviceId,
    });
    expect(optionsResponse.status).toBe(200);
    const registrationOptions = optionsResponse.json as RegistrationOptions;
    expect(registrationOptions.rpId).toBe('localhost');
    expect(registrationOptions.userVerification).toBe('required');

    const attestation = await createCredential(page, registrationOptions);

    const registered = await api('/api/v1/auth/webauthn/registration', {
      method: 'POST',
      token,
      deviceId,
      body: { response: attestation, label: 'Virtual authenticator' },
    });
    expect(registered.status, `enrolment failed: ${JSON.stringify(registered.json)}`).toBe(201);
    const credential = registered.json as {
      id: string;
      label: string;
      userVerificationCapable: boolean;
    };
    expect(credential.label).toBe('Virtual authenticator');
    // The authenticator was created with user verification, and the server records what the
    // ceremony actually reported rather than what was asked for.
    expect(credential.userVerificationCapable).toBe(true);

    // ---- the key is now an offered factor --------------------------------
    const second = await passwordSignIn(account, deviceId);
    expect(second.status, 'a key makes the password step a first step').toBe('MFA_REQUIRED');
    expect(second.methods).toContain('webauthn');
    const ticket = second.mfaTicket;
    expect(ticket).toBeTruthy();

    // ---- assert ----------------------------------------------------------
    const assertionOptionsResponse = await api('/api/v1/auth/webauthn/assertion/options', {
      method: 'POST',
      deviceId,
      body: { mfaTicket: ticket },
    });
    expect(assertionOptionsResponse.status).toBe(200);
    const assertionOptions = assertionOptionsResponse.json as AssertionOptions;
    expect(assertionOptions.allowCredentials).toHaveLength(1);

    const assertion = await getAssertion(page, assertionOptions);

    const completed = await api('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      deviceId,
      body: { mfaTicket: ticket, response: assertion },
    });
    expect(completed.status, `assertion failed: ${JSON.stringify(completed.json)}`).toBe(200);
    const login = completed.json as { status: string; tokens?: { accessToken?: string } };
    expect(login.status).toBe('AUTHENTICATED');

    const passkeyToken = login.tokens?.accessToken;
    expect(passkeyToken).toBeTruthy();

    /*
     * The claim this whole file exists to make.
     *
     * `webauthn` in amr is what AuthorizationInterceptor.checkStaffMfa requires of
     * TRUST_SAFETY_ADMIN, ADMIN and SUPER_ADMIN. Before this existed, no code path could put it
     * there, so those three roles authenticated successfully and were then refused on every single
     * route — a policy that reads as working and is in fact unsatisfiable.
     */
    const amr = readAmr(passkeyToken!);
    expect(amr, 'the passkey must be recorded as the factor that was used').toContain('webauthn');
    expect(amr).toContain('pwd');
  });

  test('an assertion cannot be replayed', async ({ page }) => {
    const deviceId = `pkr-${Date.now()}`;
    const account = await createVerifiedAccount('pkr');

    await page.goto('/login');
    await addVirtualAuthenticator(page);

    const first = await passwordSignIn(account, deviceId);
    const token = first.accessToken!;

    const options = (
      await api('/api/v1/auth/webauthn/registration/options', {
        method: 'POST',
        token,
        deviceId,
      })
    ).json as RegistrationOptions;
    const attestation = await createCredential(page, options);
    expect(
      (
        await api('/api/v1/auth/webauthn/registration', {
          method: 'POST',
          token,
          deviceId,
          body: { response: attestation, label: 'replay probe' },
        })
      ).status,
    ).toBe(201);

    const second = await passwordSignIn(account, deviceId);
    const ticket = second.mfaTicket!;
    const assertionOptions = (
      await api('/api/v1/auth/webauthn/assertion/options', {
        method: 'POST',
        deviceId,
        body: { mfaTicket: ticket },
      })
    ).json as AssertionOptions;

    const assertion = await getAssertion(page, assertionOptions);

    const firstUse = await api('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      deviceId,
      body: { mfaTicket: ticket, response: assertion },
    });
    expect(firstUse.status).toBe(200);

    /*
     * The same signed assertion, presented again.
     *
     * Both halves of the pair are single-use — the MFA ticket and the challenge — and the challenge
     * is spent *before* the signature is verified. A nonce that survives its own use is not a nonce,
     * and this is the assertion that proves it: the bytes are cryptographically valid and must still
     * be refused.
     */
    const replay = await api('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      deviceId,
      body: { mfaTicket: ticket, response: assertion },
    });
    expect(replay.status, 'a replayed assertion must not open a session').toBe(401);
  });

  test('a registration response cannot be used as an assertion', async ({ page }) => {
    const deviceId = `pkx-${Date.now()}`;
    const account = await createVerifiedAccount('pkx');

    await page.goto('/login');
    await addVirtualAuthenticator(page);

    const signedIn = await passwordSignIn(account, deviceId);
    const token = signedIn.accessToken!;

    const options = (
      await api('/api/v1/auth/webauthn/registration/options', {
        method: 'POST',
        token,
        deviceId,
      })
    ).json as RegistrationOptions;
    const attestation = await createCredential(page, options);

    /*
     * A well-formed registration response, offered to the step-up endpoint.
     *
     * Its challenge is real and unconsumed, so a server that looked the challenge up without
     * checking which ceremony it belonged to would verify a registration against assertion
     * parameters. `claimCeremony` compares the ceremony type, and this is what asserts it.
     */
    const confused = await api('/api/v1/auth/webauthn/step-up', {
      method: 'POST',
      token,
      deviceId,
      body: { response: attestation },
    });
    expect(
      [400, 401],
      `a registration must not satisfy an assertion (got ${confused.status})`,
    ).toContain(confused.status);
  });
});
