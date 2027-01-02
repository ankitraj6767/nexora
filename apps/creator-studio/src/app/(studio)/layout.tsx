import Link from 'next/link';
import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { hasSession } from '@/lib/session';
import {
  api,
  ApiError,
  redirectUnauthenticated,
  sessionRefreshUnavailable,
  sessionUnavailableError,
} from '@/lib/api';
import { signOut } from '../(auth)/actions';
import { ownAuthorId } from './content/post-receipt';

/**
 * The studio shell, and the real auth gate.
 *
 * <h2>Why the gate is a call, not a cookie check</h2>
 * Middleware can only see that a cookie exists, which is not the same as a valid session. A creator's
 * account can be suspended, or their token revoked, while the cookie is still present and
 * cryptographically valid. The only honest check is a request the API answers — `GET /users/me` — so
 * that is what gates the shell.
 *
 * <h2>Navigation is not hidden by role</h2>
 * Every entry is rendered. A surface that needs a page-admin role asks the API and renders "you do not
 * have access to this" when refused, rather than the shell inferring a role locally and hiding a link.
 * Hiding a link is a convenience, never a control, and it makes it impossible for a creator to discover
 * why something is unavailable.
 */

interface NavItem {
  href: string;
  label: string;
}

const NAVIGATION: NavItem[] = [
  { href: '/', label: 'Overview' },
  { href: '/content', label: 'Content' },
  { href: '/content/scheduled', label: 'Scheduled' },
  { href: '/comments', label: 'Comments' },
  { href: '/library', label: 'Library' },
  { href: '/pages', label: 'Pages' },
  { href: '/communities', label: 'Communities' },
  { href: '/events', label: 'Events' },
  { href: '/audience', label: 'Audience' },
  { href: '/profile', label: 'Profile' },
  { href: '/monetization', label: 'Monetization' },
];

function accountUnavailable(): ApiError {
  const message = 'Your current account could not be confirmed. Try again.';
  return new ApiError(503, { error: { code: 'DEPENDENCY_UNAVAILABLE', message } }, message);
}

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  if (!(await hasSession())) {
    if (await sessionRefreshUnavailable()) {
      throw sessionUnavailableError();
    }
    redirect('/login');
  }

  let handle: string | null = null;
  try {
    const raw = await api<unknown>('/api/v1/users/me', { expectedStatus: 200, cache: 'no-store' });
    if (!ownAuthorId(raw)) {
      // A malformed/non-self 200 is not a revoked session. Fail closed at the existing retry
      // boundary rather than rendering someone else's shell or clearing otherwise valid cookies.
      throw accountUnavailable();
    }
    const current = raw as Record<string, unknown>;
    if (current.handle != null && typeof current.handle !== 'string') {
      throw accountUnavailable();
    }
    handle = typeof current.handle === 'string' ? current.handle : null;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) {
        await redirectUnauthenticated();
      }
      if (error.isForbidden) {
        return <AccessDenied message={error.message} requestId={error.requestId} />;
      }
    }
    // A dependency outage is not a revoked session. The root retry boundary retains cookies.
    throw error;
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-header h-header border-b border-border bg-surface/95 backdrop-blur">
        <div className="flex h-full items-center gap-16 px-16">
          <Link href="/" className="nx-focusable rounded-md font-bold text-text">
            {brand.name}
            <span className="ml-8 font-normal text-text-muted">Studio</span>
          </Link>

          <div className="ml-auto flex items-center gap-12">
            <span className="text-sm text-text-muted">{handle ? `@${handle}` : 'signed in'}</span>
            <form action={signOut}>
              <button type="submit" className="nx-btn-ghost px-12">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="flex">
        <aside className="hidden w-rail shrink-0 border-r border-border md:block">
          <nav aria-label="Sections" className="sticky top-header space-y-2 p-12">
            {NAVIGATION.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                prefetch={item.href === '/events' ? false : undefined}
                className="nx-focusable flex min-h-tap items-center rounded-md px-12 text-sm font-medium text-text transition-colors duration-fast hover:bg-surface-hover"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </aside>

        <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-16 py-24">
          <div className="mx-auto max-w-content">{children}</div>
        </main>
      </div>

      {/* Below md the rail collapses to a horizontal strip rather than a drawer: a dozen destinations
          behind an icon hides the whole information architecture, and this is a tool people navigate. */}
      <nav
        aria-label="Sections"
        className="sticky bottom-0 z-header flex items-center gap-4 overflow-x-auto border-t border-border bg-surface px-8 py-4 md:hidden"
      >
        {NAVIGATION.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            prefetch={item.href === '/events' ? false : undefined}
            className="nx-focusable flex min-h-tap shrink-0 items-center rounded-md px-12 text-xs font-medium text-text-muted"
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** A valid session was refused this surface, so signing in again is not an automatic remedy. */
function AccessDenied({ message, requestId }: { message: string; requestId?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-16">
      <main id="main" tabIndex={-1} className="nx-card max-w-lg p-24">
        <h1 className="text-xl">Studio access unavailable</h1>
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
