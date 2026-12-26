import Link from 'next/link';
import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { hasSession, getAccessToken } from '@/lib/session';
import {
  staffStepUpScope,
  tokenStaffStepUpScope,
  type StaffStepUpScope,
} from '@/lib/staff-step-up-scope';
import { HardwareFactorUpgrade } from './HardwareFactorUpgrade';
import { StaffStepUpScopeProvider } from './StaffStepUpScopeProvider';
import {
  api,
  apiOrForbidden,
  ApiError,
  redirectUnauthenticated,
  sessionRefreshUnavailable,
  sessionUnavailableError,
} from '@/lib/api';
import { signOut } from '../(auth)/actions';
import type { MfaStatus, ProfileView } from '@/lib/types';

/**
 * The console shell, and the real auth gate.
 *
 * <h2>Why the gate is here and not in middleware</h2>
 * Middleware can only see that a cookie exists, which is not the same as a valid session — and for a
 * staff console the gap is wider than for the public app. A moderator's role can be revoked while their
 * token is still cryptographically valid: roles are loaded per request from `identity_user_role` and are
 * never in the JWT. So the only honest check is a call the API answers.
 *
 * <h2>What this deliberately does not do</h2>
 * It does not hide navigation based on a role it inferred locally. The links are all rendered, and each
 * screen asks the API and renders "you do not have access to this" when the answer is `403`. Hiding a
 * link is a UI convenience, never a control — and a console that hides what a reviewer cannot do makes
 * it impossible for them to discover which permission they are missing.
 *
 * The nav is annotated instead: each entry names the permission it needs, so a `SUPPORT` agent who
 * clicks Audit and gets a refusal can see why.
 */

interface NavItem {
  href: string;
  label: string;
  /** Shown in the title attribute. Not enforced here — the API enforces it. */
  permission: string;
}

const NAVIGATION: NavItem[] = [
  { href: '/', label: 'Overview', permission: 'analytics:dashboard:read' },
  { href: '/queues', label: 'Moderation queues', permission: 'moderation:queue:read' },
  { href: '/escalations', label: 'Escalations', permission: 'moderation:case:read' },
  { href: '/appeals', label: 'Appeals', permission: 'appeals:appeal:read:any' },
  { href: '/reports', label: 'Reports', permission: 'reports:report:read:any' },
  {
    href: '/content',
    label: 'Content lookup',
    permission: 'posts:post:read:case (opening a case: moderation:case:create)',
  },
  {
    href: '/moderation-history',
    label: 'Moderation history',
    permission: 'moderation:case:read (audit-trail actions: audit:log:search)',
  },
  { href: '/duplicates', label: 'Duplicate clusters', permission: 'moderation:case:read' },
  { href: '/policy', label: 'Moderation policy', permission: 'moderation:case:read' },
  { href: '/wellbeing', label: 'My wellbeing', permission: 'moderation:wellbeing:optout:own' },
  { href: '/users', label: 'Accounts', permission: 'admin:user:search' },
  {
    href: '/staff',
    label: 'Staff & roles',
    permission: 'admin:staff:read (inviting: admin:staff:create, disabling: admin:staff:disable)',
  },
  {
    href: '/approvals',
    label: 'Approvals',
    permission: 'admin:approval:grant, admin:role:grant or admin:user:state:write',
  },
  {
    href: '/data-requests',
    label: 'Data requests',
    permission: 'admin:data-request:execute',
  },
  {
    href: '/transparency-reports',
    label: 'Transparency reports',
    permission: 'admin:transparency-report:write',
  },
  { href: '/security', label: 'Security review', permission: 'security:alert:read' },
  { href: '/audit', label: 'Audit trail', permission: 'audit:log:search' },
  // Operations.
  {
    href: '/incidents',
    label: 'Incidents',
    permission: 'admin:incident:read (opening and updating: admin:incident:write)',
  },
  {
    href: '/announcements',
    label: 'Announcements',
    permission: 'admin:announcement:write',
  },
  { href: '/flags', label: 'Feature flags', permission: 'flags:read' },
  { href: '/feed-experiments', label: 'Feed experiments', permission: 'flags:read' },
  { href: '/config', label: 'Runtime config', permission: 'config:read' },
  { href: '/dead-letters', label: 'Dead-letter queue', permission: 'admin:dead-letter:read' },
  {
    href: '/page-verifications',
    label: 'Page verification',
    permission: 'pages:verification:decide:any',
  },
];

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  if (!(await hasSession())) {
    if (await sessionRefreshUnavailable()) {
      throw sessionUnavailableError();
    }
    redirect('/login');
  }

  let me: ProfileView;
  try {
    me = await api<ProfileView>('/api/v1/users/me');
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.needsStrongerFactor) {
        // Preserve the distinction between an absent second factor and a hardware-only staff role.
        const status = await apiOrForbidden<MfaStatus>('/api/v1/auth/mfa');
        return (
          <FactorRequired
            message={error.message}
            status={status}
            scope={tokenStaffStepUpScope(await getAccessToken())}
          />
        );
      }
      if (error.isUnauthenticated) {
        await redirectUnauthenticated();
      }
      if (error.isForbidden) {
        return <AccessDenied message={error.message} requestId={error.requestId} />;
      }
    }
    // An upstream failure is not a revoked session. The root retry boundary keeps cookies intact.
    throw error;
  }

  const scope = staffStepUpScope(await getAccessToken(), me.userId);
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-header h-header border-b border-border bg-surface/95 backdrop-blur">
        <div className="flex h-full items-center gap-16 px-16">
          <Link href="/" className="nx-focusable rounded-md font-bold text-text">
            {brand.name}
            <span className="ml-8 font-normal text-text-muted">Console</span>
          </Link>

          <div className="ml-auto flex items-center gap-12">
            {/*
              Who you are acting as, always visible.

              A console where the signed-in identity is not on screen is one where somebody eventually
              takes an action believing they are somebody else — and every action here is attributed and
              audited under this handle.
            */}
            <span className="text-sm text-text-muted">
              {me.handle ? `@${me.handle}` : 'signed in'}
            </span>
            <form action={signOut}>
              <button type="submit" className="nx-btn-ghost px-12">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="flex">
        <aside
          className="hidden w-rail shrink-0 border-r border-border md:block"
          aria-label="Sections"
        >
          <nav className="sticky top-header space-y-2 p-12">
            {NAVIGATION.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                title={`Requires ${item.permission}`}
                className="nx-focusable flex min-h-tap items-center rounded-md px-12 text-sm font-medium text-text transition-colors duration-fast hover:bg-surface-hover"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </aside>

        <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-16 py-24">
          <StaffStepUpScopeProvider scope={scope}>{children}</StaffStepUpScopeProvider>
        </main>
      </div>

      {/* Below md the rail collapses to a horizontal strip rather than a drawer: sixteen destinations
          behind an icon hides the whole information architecture, and this is a tool people navigate
          constantly. */}
      <nav
        aria-label="Sections"
        className="sticky bottom-0 z-header flex items-center gap-4 overflow-x-auto border-t border-border bg-surface px-8 py-4 md:hidden"
      >
        {NAVIGATION.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="nx-focusable flex min-h-tap shrink-0 items-center rounded-md px-12 text-xs font-medium text-text-muted"
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/**
 * Shown when the session cannot satisfy the staff factor requirement.
 *
 * Not a redirect, deliberately. `/login` would produce the same session and the same refusal, so a
 * loop achieves nothing except making the cause invisible.
 *
 * Two distinct situations, and telling them apart is the whole point of this screen. An account with
 * no factor at all has to enrol one; an account with a TOTP factor holding a role that requires
 * hardware has to enrol a passkey specifically. Those have different remedies, and a single "two-factor
 * authentication is required" message sends the second group to re-enter a code that will never work.
 */
function FactorRequired({
  message,
  status,
  scope,
}: {
  message: string;
  status: MfaStatus | null;
  scope: StaffStepUpScope | null;
}) {
  // No factor at all. `status` being null means even the carve-out route was refused, which should not
  // happen — treated as the same case, since "enrol a factor" is the useful advice either way.
  const hasAnyFactor = Boolean(status?.totpEnrolled) || (status?.webauthnCredentials ?? 0) > 0;
  const passkeysSupported = status?.webauthnAvailable === true;
  const canUpgrade =
    scope !== null &&
    passkeysSupported &&
    Number.isSafeInteger(status?.webauthnCredentials) &&
    (status?.webauthnCredentials ?? 0) > 0;

  return (
    <div className="flex min-h-screen items-center justify-center px-16">
      <main id="main" tabIndex={-1} className="nx-card max-w-lg p-24">
        <h1 className="text-xl">
          {hasAnyFactor ? 'A security key is required' : 'A second factor is required'}
        </h1>
        <p className="mt-12 text-sm text-text-muted">{message}</p>

        {hasAnyFactor ? (
          <p className="mt-12 text-sm text-text-muted">
            Your role needs a hardware-backed factor, so a password and an authenticator code are
            not enough.{' '}
            {passkeysSupported
              ? (status?.webauthnCredentials ?? 0) > 0
                ? canUpgrade
                  ? 'Use your registered passkey to confirm this session, or sign out and sign in with it.'
                  : 'Sign out, then sign in to the console using your registered passkey.'
                : `Enrol a passkey in your ${brand.name} account security settings, then sign in to the console with it.`
              : 'Passkeys are not configured in this deployment, so this role cannot currently be used here — ask an administrator.'}{' '}
            Alternatively, ask for a role that does not require one.
          </p>
        ) : (
          <p className="mt-12 text-sm text-text-muted">
            Staff accounts need a second factor on every sign-in, and this account has none
            enrolled. Enrol an authenticator app
            {passkeysSupported ? ' or a passkey' : ''} on your account, then sign in again.
          </p>
        )}

        {status ? (
          <dl className="mt-16 space-y-4 text-xs text-text-subtle">
            <div>
              <dt className="inline font-medium">Authenticator app: </dt>
              <dd className="inline">{status.totpEnrolled ? 'enrolled' : 'not enrolled'}</dd>
            </div>
            <div>
              <dt className="inline font-medium">Passkeys: </dt>
              <dd className="inline">
                {passkeysSupported
                  ? `${status.webauthnCredentials ?? 0} enrolled`
                  : 'not available in this deployment'}
              </dd>
            </div>
          </dl>
        ) : null}

        {canUpgrade && scope ? <HardwareFactorUpgrade scope={scope} /> : null}
        <form action={signOut} className="mt-24">
          <button type="submit" className="nx-btn-secondary">
            Sign out
          </button>
        </form>
      </main>
    </div>
  );
}

/** A valid session was refused this surface, so signing in again is not an automatic remedy. */
function AccessDenied({ message, requestId }: { message: string; requestId?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-16">
      <main id="main" tabIndex={-1} className="nx-card max-w-lg p-24">
        <h1 className="text-xl">Console access unavailable</h1>
        <p role="alert" className="mt-12 text-sm text-text-muted">
          {message}
        </p>
        <p className="mt-8 text-sm text-text-muted">
          Your current session cannot open this workspace. Ask for help if the refusal is
          unexpected.
        </p>
        {requestId ? <p className="mt-8 text-xs text-text-subtle">Reference: {requestId}</p> : null}
        <form action={signOut} className="mt-16">
          <button type="submit" className="nx-btn-secondary">
            Sign out
          </button>
        </form>
      </main>
    </div>
  );
}
