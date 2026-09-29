import Link from 'next/link';
import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { hasSession } from '@/lib/session';
import { api, ApiError } from '@/lib/api';
import { signOut } from '../(auth)/actions';
import type { ProfileView } from '@/lib/types';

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
  { href: '/audience', label: 'Audience' },
  { href: '/profile', label: 'Profile' },
  { href: '/monetization', label: 'Monetization' },
];

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  if (!(await hasSession())) {
    redirect('/login');
  }

  let me: ProfileView;
  try {
    me = await api<ProfileView>('/api/v1/users/me');
  } catch (error) {
    // Anything the API refuses on /users/me means there is no usable session to render the studio for,
    // and the answer is the sign-in screen. A creator account is not forced to hold a hardware factor,
    // so there is no staff-style "your role needs a passkey" branch to distinguish here.
    if (error instanceof ApiError && (error.isUnauthenticated || error.isForbidden)) {
      redirect('/login');
    }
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
            className="nx-focusable flex min-h-tap shrink-0 items-center rounded-md px-12 text-xs font-medium text-text-muted"
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
