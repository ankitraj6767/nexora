import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import type { TestAccount } from './helpers/account';

/**
 * Two small surfaces that used to be recorded as gaps:
 *
 *   - a `COMMUNITY`-visibility event, which needs a picker over the host's own communities;
 *   - the TOTP enrolment QR code, which must be encoded locally and must actually scan.
 *
 * The QR test decodes the rendered symbol with an independent decoder (`jsqr`) in the page. Comparing the SVG
 * against the same encoder that drew it would prove nothing about whether a phone can read it.
 */

const HEADERS = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'web',
  'X-Nexora-App-Version': '0.1.0',
};

async function tokenFor(account: TestAccount): Promise<string> {
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ identifier: account.email, password: account.password }),
  });
  const body = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = body.tokens?.accessToken;
  if (!token) {
    throw new Error(`Login failed for ${account.email}: ${response.status}`);
  }
  return token;
}

async function createCommunity(owner: TestAccount, slug: string, name: string): Promise<string> {
  const token = await tokenFor(owner);
  const response = await fetch(`${API_URL}/api/v1/communities`, {
    method: 'POST',
    headers: { ...HEADERS, Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      slug,
      name,
      visibility: 'PUBLIC',
      approvalRequired: false,
      postApprovalRequired: false,
    }),
  });
  const raw = await response.text();
  expect(response.status, raw).toBe(201);
  return (JSON.parse(raw) as { id: string }).id;
}

function soonLocal(hoursAhead: number): string {
  const at = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

test.describe('community events', () => {
  test('a member hosts a COMMUNITY event from the community page', async ({ page }) => {
    test.slow();
    const owner = await createVerifiedAccount('cevowner');
    const suffix = Date.now().toString(36);
    const slug = `cev${suffix}`;
    const name = `Playwright Riders ${suffix}`;
    const communityId = await createCommunity(owner, slug, name);

    await signIn(page, owner);
    await page.goto(`/c/${slug}`);
    const community = page.getByRole('main');
    await expect(community.getByRole('heading', { name: 'Upcoming events' })).toBeVisible();
    await expect(community.getByText('No upcoming events.', { exact: true })).toBeVisible();
    await community.getByRole('link', { name: 'Create an event' }).click();
    await page.waitForURL(`**/events/new?community=${communityId}`);

    // Preselected from the link: the COMMUNITY radio is checked and the picker names this community.
    await expect(page.getByRole('radio', { name: /^Community/ })).toBeChecked();
    await expect(page.getByLabel('Community', { exact: true })).toHaveValue(communityId);

    await page.getByLabel('Name', { exact: true }).fill('Playwright Community Ride');
    await page.getByLabel('Starts', { exact: true }).fill(soonLocal(50));
    await page.getByRole('button', { name: 'Create event' }).click();
    await page.waitForURL(/\/e\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(
      page.getByRole('heading', { name: 'Playwright Community Ride', level: 1 }),
    ).toBeVisible();

    // And it is listed on the community.
    await page.goto(`/c/${slug}`);
    await expect(community.getByText('Playwright Community Ride', { exact: true })).toBeVisible();
  });

  test('the COMMUNITY option is absent for somebody in no communities', async ({ page }) => {
    const loner = await createVerifiedAccount('cevloner');
    await signIn(page, loner);
    await page.goto('/events/new');
    await expect(page.getByRole('radio', { name: /^Public/ })).toBeChecked();
    await expect(page.getByRole('radio', { name: /^Community/ })).toHaveCount(0);
  });

  test('choosing COMMUNITY requires picking a community', async ({ page }) => {
    const owner = await createVerifiedAccount('cevpick');
    const suffix = Date.now().toString(36);
    const communityId = await createCommunity(owner, `cvp${suffix}`, `Picker ${suffix}`);

    await signIn(page, owner);
    await page.goto('/events/new');
    await page.getByLabel('Name', { exact: true }).fill('Needs a community');
    await page.getByLabel('Starts', { exact: true }).fill(soonLocal(30));
    await page.getByRole('radio', { name: /^Community/ }).check();

    const submit = page.getByRole('button', { name: 'Create event' });
    await expect(submit).toBeDisabled();
    await page.getByLabel('Community', { exact: true }).selectOption(communityId);
    await expect(submit).toBeEnabled();
  });
});

/** Decodes the QR code on the page with jsQR, independently of the encoder that drew it. */
async function decodeQr(page: Page): Promise<string | null> {
  // Playwright runs from apps/web, where the devDependency is installed.
  await page.addScriptTag({ path: path.join(process.cwd(), 'node_modules/jsqr/dist/jsQR.js') });
  return page.evaluate(async () => {
    const svg = document.querySelector('[data-testid="totp-qr"]');
    if (!svg) {
      return null;
    }
    const markup = new XMLSerializer().serializeToString(svg);
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    await image.decode();
    const size = 400;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) {
      return null;
    }
    context.imageSmoothingEnabled = false;
    context.drawImage(image, 0, 0, size, size);
    const pixels = context.getImageData(0, 0, size, size);
    const decode = (
      window as unknown as {
        jsQR: (data: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
      }
    ).jsQR;
    return decode(pixels.data, size, size)?.data ?? null;
  });
}

test.describe('authenticator QR code', () => {
  test('the enrolment QR code scans to the same secret as the setup key', async ({ page }) => {
    const account = await createVerifiedAccount('e2eqr');
    await signIn(page, account);
    await page.goto('/settings/security');

    const panel = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /^authenticator app$/i }) });
    await panel.getByRole('button', { name: /set up authenticator app/i }).click();

    const qr = panel.getByRole('img', { name: /QR code to add .* to your authenticator app/ });
    await expect(qr).toBeVisible();
    const key = (await panel.getByLabel('Setup key').textContent())?.replace(/\s/g, '') ?? '';
    const link = await panel
      .getByRole('link', { name: 'Open in authenticator app' })
      .getAttribute('href');

    const decoded = await decodeQr(page);
    expect(decoded, 'the QR code should decode').not.toBeNull();
    expect(decoded).toBe(link);
    const uri = new URL(decoded ?? '');
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.searchParams.get('secret')).toBe(key);
  });
});
