import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { hasSession } from '@/lib/session';
import { api } from '@/lib/api';
import { signOut } from '../(auth)/actions';
import type { ProfileView } from '@/lib/types';

export const metadata: Metadata = {
  // Every authenticated surface is noindex. The root layout defaults to indexable for public
  // profiles, so this segment has to opt out explicitly — brief §83: private content must never
  // leak through SEO.
  robots: { index: false, follow: false },
};

/**
 * The signed-in shell.
 *
 * Two columns at `lg`, one below it. Brief §42 describes a three-column desktop layout with a right
 * rail of suggestions and trending; that rail is absent because recommendations and trending do not
 * exist as endpoints. An empty or placeholder-filled rail would be decoration pretending to be a
 * feature, so the feed takes the space instead.
 *
 * The gate is here rather than in middleware because middleware cannot cheaply verify a token — it
 * would only check that a cookie is present, which is not the same thing. This layout asks the API
 * who the viewer is, so an expired or revoked session redirects rather than rendering a shell
 * around failing requests.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!(await hasSession())) {
    redirect('/login');
  }

  // ProfileView, which is what this endpoint actually returns. It was previously typed as an invented
  // `MeResponse` with fields the server never sends.
  let me: ProfileView;
  try {
    me = await api<ProfileView>('/api/v1/users/me');
  } catch {
    // The cookie exists but the session is gone — revoked, expired past refresh, or the account was
    // deleted. Sending the user to sign in is the only honest outcome.
    redirect('/login');
  }

  /*
   * Every entry here points at a route that exists. That is worth stating because it did not used to:
   * the Profile link shipped before `/u/[handle]` did, so the one destination unique to this nav was a
   * 404 for anybody who clicked it.
   *
   * Still absent, deliberately: Messages and Communities. Both are fully built on the API — `messaging`
   * has conversations, requests, receipts and realtime fan-out; `communities` has 35 routes — and
   * neither has a screen. A nav entry is the most confident possible promise that something exists, so
   * they are added when the screens are, not before. Tracked in TODO.md.
   */
  const navigation = [
    { href: '/feed', label: 'Home' },
    { href: '/search', label: 'Search' },
    { href: '/notifications', label: 'Notifications' },
    { href: '/requests', label: 'Requests' },
    // `handle` is optional in the generated type because springdoc cannot infer non-nullability from
    // a Java record. It is always present in practice, but the Profile link is omitted rather than
    // pointed at `/u/undefined` if it ever is not — a dead link is worse than a missing one.
    ...(me.handle ? [{ href: `/u/${me.handle}`, label: 'Profile' }] : []),
    { href: '/settings', label: 'Settings' },
  ];

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-header h-header border-b border-border bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-full max-w-content items-center gap-16 px-16">
          <Link href="/feed" className="nx-focusable rounded-md text-lg font-bold text-text">
            {brand.name}
          </Link>

          <div className="ml-auto flex items-center gap-4">
            {/*
              Destinations, desktop only.

              Hidden below `lg` because the bottom navigation already carries them there. Rendering
              both did not merely duplicate the links — with enough destinations the header ran out of
              width and the "Requests" link overlapped the sign-out button, intercepting its pointer
              events. The button was visible, enabled and completely unclickable, which is the worst
              version of a broken control: it looks fine and reports nothing.

              Also a labelling fix. Two <nav> elements both named "Main" used to be present at the
              same time on a narrow viewport, so a screen-reader user was offered the same landmark
              twice. Only one is in the tree at any width now.
            */}
            <nav aria-label="Main" className="hidden items-center gap-4 lg:flex">
              {navigation.map((item) => (
                <Link key={item.href} href={item.href} className="nx-btn-ghost px-12">
                  {item.label}
                </Link>
              ))}
            </nav>

            {/*
              Sign-out is a form POST, not a link. A GET that mutates state can be triggered by a
              prefetch or an image tag, and "signed out by visiting a page" is a real bug class.

              Outside the <nav> on purpose: ending a session is an action, not a destination, and a
              navigation landmark that contains a submit button misdescribes what is in it.
            */}
            <form action={signOut}>
              <button type="submit" className="nx-btn-ghost px-12">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-content gap-24 px-16 py-24">
        {/*
          Desktop rail. Hidden below lg rather than collapsed into a hamburger: with three
          destinations, a drawer adds a tap to reach anything and hides the whole information
          architecture behind an icon.
        */}
        <aside className="hidden w-rail shrink-0 lg:block" aria-label="Sections">
          <nav className="sticky top-[calc(theme(height.header)+24px)] space-y-2">
            {navigation.map((item) => (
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

        {/* tabIndex={-1}: a <main> is not focusable by default, so the skip link would scroll
            without moving focus. See the note in (auth)/layout.tsx. */}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-feed">
          {children}
        </main>
      </div>

      {/* Mobile bottom navigation. Brief §41. */}
      <nav
        aria-label="Main"
        className="sticky bottom-0 z-header flex h-nav items-center justify-around border-t border-border bg-surface lg:hidden"
      >
        {navigation.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="nx-focusable flex min-h-tap flex-1 items-center justify-center rounded-md text-xs font-medium text-text-muted"
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
