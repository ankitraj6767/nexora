import { expect, test, type Page } from '@playwright/test';
import { API_URL, clearRateLimits, createAccount, grantRole } from './helpers/staff';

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

/** Actual virtual-authenticator registration for a disposable synthetic account. */
async function registerCredential(page: Page, options: RegistrationOptions): Promise<string> {
  return page.evaluate(async (opts) => {
    const decode = (value: string): Uint8Array<ArrayBuffer> => {
      const base = value.replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(base.padEnd(base.length + ((4 - (base.length % 4)) % 4), '='));
      const result = new Uint8Array(new ArrayBuffer(raw.length));
      for (let i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i);
      return result;
    };
    const encode = (bytes: ArrayBuffer) =>
      btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: decode(opts.challenge),
        rp: { id: opts.rpId, name: opts.rpName },
        user: {
          id: decode(opts.userHandle),
          name: opts.userName,
          displayName: opts.userDisplayName,
        },
        pubKeyCredParams: opts.algorithms.map((alg) => ({ alg, type: 'public-key' as const })),
        timeout: opts.timeoutMs,
        excludeCredentials: opts.excludeCredentials.map((id) => ({
          type: 'public-key' as const,
          id: decode(id),
        })),
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none',
      },
    })) as PublicKeyCredential | null;
    if (!credential) throw Error('Virtual authenticator returned no registration');
    const response = credential.response as AuthenticatorAttestationResponse;
    return JSON.stringify({
      id: credential.id,
      rawId: encode(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(),
      response: {
        clientDataJSON: encode(response.clientDataJSON),
        attestationObject: encode(response.attestationObject),
        transports: response.getTransports(),
      },
    });
  }, options);
}

test('a hardware-required synthetic staff account signs in through the actual console passkey UI', async ({
  page,
  context,
  baseURL,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium' ||
      process.env.GITHUB_ACTIONS !== 'true' ||
      API_URL !== 'http://localhost:8080' ||
      process.env.NEXORA_PG_HOST !== 'localhost' ||
      process.env.NEXORA_PG_DB !== 'nexora' ||
      process.env.NEXORA_PG_PORT !== '5432' ||
      baseURL !== 'http://localhost:3201',
    'Synthetic virtual authenticator requires the exact disposable hosted browser services.',
  );
  test.setTimeout(180_000);
  const origin = 'http://localhost:3201';
  const created = await createAccount('staffpkui');
  const account = created.account;
  grantRole(account, 'ADMIN');
  const deviceId = `e2e-staffpkui-${Date.now()}`;
  const headers = {
    'Content-Type': 'application/json',
    'X-Nexora-Platform': 'admin',
    'X-Nexora-App-Version': '0.1.0',
    'X-Nexora-Device-Id': deviceId,
  };
  const call = async (
    path: string,
    token: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ) =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  expect((await call(`/api/v1/admin/users/${account.userId}`, created.accessToken)).status).toBe(
    403,
  );

  // Only this synthetic same-origin registration host is intercepted; sign-in uses the actual Next app.
  const registrationHost = `${origin}/__staff_passkey_registration_fixture__`;
  await page.route(registrationHost, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><title>Disposable WebAuthn registration</title></html>',
    }),
  );
  await page.goto(registrationHost);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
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
  const options = await call(
    '/api/v1/auth/webauthn/registration/options',
    created.accessToken,
    undefined,
    'POST',
  );
  expect(options.status).toBe(200);
  const registered = await call('/api/v1/auth/webauthn/registration', created.accessToken, {
    label: 'Disposable console passkey',
    response: await registerCredential(page, (await options.json()) as RegistrationOptions),
  });
  expect(registered.status).toBe(201);
  expect((await call('/api/v1/auth/logout', created.accessToken, undefined, 'POST')).status).toBe(
    204,
  );
  expect((await call('/api/v1/users/me', created.accessToken)).status).toBe(401);
  await page.unroute(registrationHost);

  clearRateLimits();
  await page.goto('/login?next=%2Fusers');
  await page.getByLabel('Email or username').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Confirm it.s you/ })).toBeVisible();
  const pending = (await context.cookies(`${origin}/login`)).find(
    (cookie) => cookie.name === 'nxs_mfa',
  );
  expect(
    Boolean(pending?.httpOnly && pending.sameSite === 'Strict' && pending.path === '/login'),
  ).toBe(true);
  await expect(page.locator('input[name="mfaTicket"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.cookie.includes('nxs_mfa'))).toBe(false);
  await expect(page.getByRole('button', { name: 'Use passkey', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Use passkey', exact: true }).click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();

  const cookies = await context.cookies(`${origin}/login`);
  const access = cookies.find((cookie) => cookie.name === 'nxs_at');
  const refresh = cookies.find((cookie) => cookie.name === 'nxs_rt');
  expect(
    Boolean(
      access?.httpOnly &&
        refresh?.httpOnly &&
        access.sameSite === 'Strict' &&
        refresh.sameSite === 'Strict',
    ),
  ).toBe(true);
  expect(cookies.some((cookie) => cookie.name === 'nxs_mfa' && cookie.value !== '')).toBe(false);
  if (!access?.value) throw Error('Authenticated staff cookie missing');
  const payload = access.value.split('.')[1];
  if (!payload) throw Error('Staff session receipt missing claim payload');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    amr?: string[];
  };
  expect(claims.amr).toEqual(expect.arrayContaining(['pwd', 'webauthn']));
  // No fabricated claims/cookies: independently read only this synthetic account with the actual issued session.
  const browserDevice = cookies.find((cookie) => cookie.name === 'nx_did')?.value;
  if (!browserDevice) throw Error('Browser device binding missing');
  const authorized = await fetch(`${API_URL}/api/v1/admin/users/${account.userId}`, {
    headers: {
      ...headers,
      'X-Nexora-Device-Id': browserDevice,
      Authorization: `Bearer ${access.value}`,
    },
  });
  expect(authorized.status).toBe(200);
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await call('/api/v1/users/me', access.value)).status).toBe(401);
});
