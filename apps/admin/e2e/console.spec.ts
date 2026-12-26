import { test, expect } from '@playwright/test';
import {
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  signInPasswordOnly,
  completePendingTotpSignIn,
  type StaffAccount,
} from './helpers/staff';

/**
 * The console writes apostrophes as `&rsquo;`, so its accessible text carries U+2019 and not `'`.
 *
 * Matched with a character class rather than by pasting the typographic character, because the
 * difference is invisible in a diff — and the failure it causes is not symmetric. A positive assertion
 * with the wrong apostrophe fails loudly; the negative one below (`toHaveCount(0)`) would have *passed*
 * with the refusal notice on screen, which is the assertion that most needs to be right.
 */
const NO_ACCESS = /You don[’']t have access to this section\./;
const CONFIRM_HEADING = /^Confirm it[’']s you$/;

/**
 * The staff console, end to end, against the real API.
 *
 * <h2>What this suite is for</h2>
 * `scripts/smoke-admin.sh` proves the API's controls hold. This proves the console and the server agree
 * — that a two-step staff sign-in actually establishes a session the screens can use, that a role
 * without a permission renders a per-panel refusal rather than a broken page, and that the screens read
 * the fields the API actually sends. Those failures are invisible to a curl suite: the whole reason the
 * web suite exists is that a login response nested one level deeper than the client expected passed
 * every API assertion while sign-in was completely broken in the browser.
 */

test.describe('console sign-in', () => {
  test('a staff account with no second factor is told which factor it needs', async ({ page }) => {
    const { account } = await createAccount('csnf');
    grantRole(account, 'MODERATOR');

    // Password only. The account has no TOTP, so the password step completes outright and the session
    // carries amr={pwd} — which checkStaffMfa refuses on every route.
    await signInPasswordOnly(page, account);

    /*
     * The screen this produces is the one that matters. Redirecting to /login here would loop: signing
     * in again yields the same session and the same refusal, so the cause would be invisible.
     *
     * It must also say the *right* thing. "You have no factor" and "your role needs a hardware one" are
     * both 403 MFA_REQUIRED, and the console distinguishes them by asking GET /auth/mfa — which is
     * reachable only because of the @PermitStaffFactorEnrolment carve-out. This assertion is that
     * carve-out being used for its stated purpose.
     */
    await expect(page.getByRole('heading', { name: 'A second factor is required' })).toBeVisible();
    await expect(page.getByText('this account has none enrolled')).toBeVisible();
    await expect(page.getByText(/Authenticator app:\s*not enrolled/)).toBeVisible();

    // And there is a way out that is not a loop.
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();
  });

  test('a staff account with TOTP signs in through both steps', async ({ page }) => {
    const { account, accessToken } = await createAccount('cstp');
    await enrolTotp(account, accessToken);
    grantRole(account, 'MODERATOR');

    await signInPasswordOnly(page, account);

    // The password step must now stop and ask, because the account can produce a factor.
    await expect(page.getByRole('heading', { name: CONFIRM_HEADING })).toBeVisible();

    const code = page.getByLabel('Authentication code', { exact: true });
    await expect(code).toBeVisible();

    // The field must accept a recovery code as well as six digits — the server takes either in one
    // field because that is how people type them. A numeric pattern here would make recovery codes
    // unenterable, which is the one path that matters when somebody has lost their phone.
    await expect(code).not.toHaveAttribute('pattern', /\[0-9\]/);

    await completePendingTotpSignIn(page, account);
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  });

  test('an unauthenticated visitor is sent to sign in', async ({ page }) => {
    await page.goto('/users');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Console sign-in' })).toBeVisible();
  });

  test('signing out ends the session and the console becomes unreachable', async ({ page }) => {
    const { account, accessToken } = await createAccount('csso');
    await enrolTotp(account, accessToken);
    grantRole(account, 'MODERATOR');
    await signIn(page, account);

    await page.getByRole('button', { name: /sign out/i }).click();
    await expect(page).toHaveURL(/\/login$/);

    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe('console screens', () => {
  /** A signed-in SENIOR_MODERATOR: the widest role reachable without a passkey. */
  async function seniorModerator(): Promise<StaffAccount> {
    const { account, accessToken } = await createAccount('cssm');
    await enrolTotp(account, accessToken);
    grantRole(account, 'SENIOR_MODERATOR');
    return account;
  }

  test('the overview renders account figures with their caveats', async ({ page }) => {
    const account = await seniorModerator();
    await signIn(page, account);

    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Accounts' })).toBeVisible();
    await expect(page.getByText('Total accounts')).toBeVisible();

    /*
     * The caveats are asserted, not treated as decoration.
     *
     * The server returns them because "active" here means an authenticated request rather than
     * engagement, and because content and moderation volumes are absent rather than zero. A dashboard
     * that dropped them would be presenting numbers that invite exactly the wrong reading, so their
     * presence is a requirement of the screen.
     */
    await expect(page.getByRole('heading', { name: 'What these numbers mean' })).toBeVisible();
    await expect(page.getByText(/not an engagement measure/)).toBeVisible();
  });

  test('the moderation queues render and offer a claim', async ({ page }) => {
    const account = await seniorModerator();
    await signIn(page, account);

    await page.getByRole('link', { name: 'Moderation queues' }).first().click();
    await expect(page.getByRole('heading', { name: 'Moderation queues' })).toBeVisible();

    // Either there are queues with a claim button, or an explicit empty state. Both are correct; what
    // must not happen is a blank panel that leaves a reviewer unsure whether it loaded.
    const claim = page.getByRole('button', { name: /claim next/i }).first();
    const empty = page.getByText('Nothing is queued.');
    await expect(claim.or(empty)).toBeVisible();
  });

  test('account search requires a term and finds an account in any state', async ({ page }) => {
    const account = await seniorModerator();
    await signIn(page, account);

    await page.getByRole('link', { name: 'Accounts' }).first().click();
    await expect(page.getByRole('heading', { name: 'Accounts' })).toBeVisible();

    // Before searching, the screen says a term is needed rather than listing the table.
    await expect(page.getByText('Enter at least two characters to search.')).toBeVisible();

    await page.getByLabel('Handle or name', { exact: true }).fill(account.handle);
    await page.getByRole('button', { name: 'Search' }).click();

    // The console's own account is findable, which is enough to prove the round trip.
    await expect(page.getByRole('link', { name: `@${account.handle}` })).toBeVisible();

    await page.getByRole('link', { name: `@${account.handle}` }).click();
    await expect(page.getByRole('heading', { name: `@${account.handle}` })).toBeVisible();

    // The detail screen must show the role grants and the live session, which is the whole reason the
    // server assembles all three in one response.
    await expect(page.getByRole('heading', { name: 'Roles' })).toBeVisible();
    await expect(page.getByText('SENIOR_MODERATOR')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Live sessions' })).toBeVisible();

    /*
     * The account actions are behind a marked danger zone, and the state control is present but the
     * account cannot actually be banned by this role — admin:user:state:write is TRUST_SAFETY_ADMIN and
     * ADMIN, both of which need a passkey. The control being visible and refusing is the honest
     * behaviour: hiding it would leave a reviewer unable to discover which permission they lack.
     */
    await expect(page.getByRole('heading', { name: 'Account actions' })).toBeVisible();
  });

  test('a moderator is refused the audit trail, per panel, without breaking the page', async ({
    page,
  }) => {
    const { account, accessToken } = await createAccount('csau');
    await enrolTotp(account, accessToken);
    // MODERATOR deliberately holds no audit:log:search — most of what the trail records is moderator
    // activity, and the people whose work is recorded are not the people who can search it.
    grantRole(account, 'MODERATOR');
    await signIn(page, account);

    await page.goto('/audit');

    // The page renders. The panel refuses, and names the permission so the reviewer can ask for it.
    await expect(page.getByRole('heading', { name: 'Audit trail' })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    await expect(page.getByText('audit:log:search')).toBeVisible();
  });

  test('a senior moderator can read the audit trail and verify the chain', async ({ page }) => {
    const account = await seniorModerator();
    await signIn(page, account);

    await page.goto('/audit');
    await expect(page.getByRole('heading', { name: 'Audit trail' })).toBeVisible();

    // Reading is permitted for this role, so the refusal notice must be absent.
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    /*
     * Chain verification needs audit:integrity:verify, which SENIOR_MODERATOR does not hold — so the
     * button is present and the attempt is refused. Asserting the refusal is the point: it proves the
     * console surfaces the server's answer rather than pretending the action succeeded.
     */
    await page.getByRole('button', { name: /verify the chain/i }).click();
    await expect(
      page.getByText(/don't have permission|Two-factor|security key/i).first(),
    ).toBeVisible();
  });

  test('the staff roster and permission matrix render for the roles that can see them', async ({
    page,
  }) => {
    const account = await seniorModerator();
    await signIn(page, account);

    await page.goto('/staff');
    await expect(page.getByRole('heading', { name: 'Staff & roles' })).toBeVisible();

    // admin:staff:read is ADMIN-only, so the roster refuses for this role.
    await expect(page.getByText(NO_ACCESS).first()).toBeVisible();

    // The permission matrix is readable by every staff role — publishing what a role confers is not a
    // disclosure worth restricting, and a reviewer who cannot see it will approve a grant they did not
    // intend.
    await expect(page.getByRole('heading', { name: 'What each role confers' })).toBeVisible();
    await expect(page.getByText('SUPER_ADMIN')).toBeVisible();

    // The matrix must mark which roles cannot be granted and which need hardware, because those are the
    // two facts that change what a reviewer should do.
    await expect(page.getByText('not grantable').first()).toBeVisible();
    await expect(page.getByText('needs a passkey').first()).toBeVisible();
  });

  test('no console page is indexable', async ({ page }) => {
    const account = await seniorModerator();
    await signIn(page, account);

    // Asserted on the HTTP header, not the meta tag. The header also covers the responses React never
    // renders — an error page, a redirect — which is where a meta-only approach leaks.
    const response = await page.goto('/');
    expect(response?.headers()['x-robots-tag']).toContain('noindex');
    expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  });
});
