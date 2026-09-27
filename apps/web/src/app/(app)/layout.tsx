import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { hasSession } from '@/lib/session';
import { api, ApiError } from '@/lib/api';
import { signOut } from '../(auth)/actions';
import type { ProfileView } from '@/lib/types';
import { RealtimeProvider } from './RealtimeProvider';
import { NotificationsLabel } from './NotificationsLabel';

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
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      // The cookie exists but the session is gone — revoked from another device, expired past refresh, or
      // the account was deleted. It goes through a route that *clears* the cookies first: redirecting
      // straight to /login looped, because /login sees a cookie, assumes a session and sends the user
      // back here, and a revoked session produced ERR_TOO_MANY_REDIRECTS instead of a sign-in screen.
      redirect('/session/expired');
    }
    // Anything else — the API is down, a 5xx — is not a reason to sign somebody out. It goes to the error
    // boundary, which offers a retry and keeps the session for when the API is back.
    throw error;
  }

  /*
   * Every entry here points at a route that exists. That is worth stating because it did not used to:
   * the Profile link shipped before `/u/[handle]` did, so the one destination unique to this nav was a
   * 404 for anybody who clicked it.
   *
   * Messages and Communities are both present now, because `/messages` and `/communities` both exist.
   * Nothing in this list is aspirational: a nav entry is the most confident possible promise that
   * something exists, so an entry goes in when its screens do and not before.
   *
   * Events and Discover are here for the same reason: `/events`, `/events/new`, `/e/[eventId]` and
   * `/discover` all exist.
   *
   * Stories, Reels, Pages and Saved joined the list once their screens landed — `/stories`(+`/new`,
   * `/[userId]`), `/reels`, `/pages`(+`/new`, `/[pageId]`) and `/saved` all exist now, each wired to a
   * real endpoint. A nav entry is the most confident promise that something exists, so an entry goes in
   * when its screens do and not before; these were held back until this change for exactly that reason.
   *
   * The list is now fourteen destinations, well past the point where a curated subset plus a "More"
   * surface would be the better answer. The mobile row contains the overflow by scrolling (see the
   * bottom nav below), so the page is never wider than the viewport — but a proper information-
   * architecture pass to group these is the largest outstanding piece of navigation work, recorded in
   * TODO.md.
   */
  // The badge's starting value; the realtime stream keeps it current. A failure costs the badge, not the page.
  const unread = await api<{ unread?: number }>('/api/v1/notifications/unread-count')
    .then((result) => result.unread ?? 0)
    .catch(() => 0);
  const navigation: { href: string; label: React.ReactNode }[] = [
    { href: '/feed', label: 'Home' },
    { href: '/search', label: 'Search' },
    { href: '/stories', label: 'Stories' },
    { href: '/reels', label: 'Reels' },
    { href: '/messages', label: 'Messages' },
    { href: '/discover', label: 'Discover' },
    { href: '/communities', label: 'Communities' },
    { href: '/pages', label: 'Pages' },
    { href: '/events', label: 'Events' },
    { href: '/notifications', label: <NotificationsLabel initial={unread} /> },
    { href: '/saved', label: 'Saved' },
    { href: '/requests', label: 'Requests' },
    // `handle` is optional in the generated type because springdoc cannot infer non-nullability from
    // a Java record. It is always present in practice, but the Profile link is omitted rather than
    // pointed at `/u/undefined` if it ever is not — a dead link is worse than a missing one.
    ...(me.handle ? [{ href: `/u/${me.handle}`, label: 'Profile' }] : []),
    { href: '/settings', label: 'Settings' },
  ];

  return (
    <RealtimeProvider>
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

        {/*
        Mobile bottom navigation. Brief §41.

        <h2>Why this scrolls instead of dividing the width evenly</h2>
        It used to be `justify-around` with `flex-1` on each item, which silently depended on there being few
        enough destinations to fit. Adding Communities made eight, and at a 412px phone width eight labels do not
        fit — so the row grew past the viewport and took the whole page with it. Every element on the page then sat
        at an x-position outside the viewport, which is why the failure did not look like a layout bug at all:
        Playwright reported "element is not stable" on a button that is plainly visible in the screenshot, because
        the layout kept shifting as it scrolled to reach it.

        This is the second time the same mistake has been made in this file. The header nav previously ran out of
        width and put the Requests link on top of the sign-out button, making it unclickable while looking fine —
        which is recorded a few lines up. The fix there was to hide the header nav below `lg`; the fix here cannot
        be, because this *is* the small-screen navigation.

        So the overflow is contained rather than avoided: `overflow-x-auto` keeps it inside the nav, and
        `shrink-0` with a tap-sized minimum stops the labels from being crushed into each other. The page is
        never wider than the viewport again regardless of how many destinations are added, which is the property
        that actually matters — a scrollable nav is a mild compromise, a horizontally scrolling page is broken.

        A curated subset of five would be the nicer answer and is not done here, because every destination on this
        list is currently reachable *only* from it on a phone. Dropping three would make them unreachable, which
        is worse than a nav that scrolls. Recorded in TODO.md.
      */}
        <nav
          aria-label="Main"
          className="sticky bottom-0 z-header flex h-nav items-center gap-2 overflow-x-auto border-t border-border bg-surface px-4 lg:hidden"
        >
          {navigation.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="nx-focusable flex min-h-tap min-w-tap shrink-0 flex-1 items-center justify-center rounded-md px-8 text-xs font-medium text-text-muted"
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </div>
    </RealtimeProvider>
  );
}
