import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getViewer } from '@/lib/viewer';
import { NOINDEX } from '@/lib/seo';
import { AppShell } from '../_shell/AppShell';
import { ConnectivityProvider } from '../_connectivity/ConnectivityProvider';
import { OfflineBanner } from '../_connectivity/OfflineBanner';

export const metadata: Metadata = {
  // Every authenticated surface is noindex. The root layout defaults to indexable for the public routes in
  // `(public)`, so this segment has to opt out explicitly — brief §83: private content must never leak
  // through SEO.
  robots: NOINDEX,
};

/**
 * The signed-in-only segment: feed, messages, settings and everything else that means nothing without an
 * account.
 *
 * The shell itself (navigation, right rail) is `_shell/AppShell.tsx`, shared with `(public)` — which renders
 * profiles, posts, pages, communities and events for anonymous readers too.
 *
 * The gate is here rather than in middleware because middleware cannot cheaply verify a token — it
 * would only check that a cookie is present, which is not the same thing. This layout asks the API
 * who the viewer is, so an expired or revoked session redirects rather than rendering a shell
 * around failing requests.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  if (viewer.kind === 'anonymous') {
    redirect('/login');
  }
  if (viewer.kind === 'expired') {
    // The cookie exists but the session is gone — revoked from another device, expired past refresh, or
    // the account was deleted. It goes through a route that *clears* the cookies first: redirecting
    // straight to /login looped, because /login sees a cookie, assumes a session and sends the user
    // back here, and a revoked session produced ERR_TOO_MANY_REDIRECTS instead of a sign-in screen.
    redirect('/session/expired');
  }
  // Anything else — the API is down, a 5xx — was thrown by getViewer and goes to the error boundary, which
  // offers a retry and keeps the session for when the API is back.
  // The connectivity provider wraps the content (not the shell) so the banner sits at the top of <main>, and
  // every composer inside can say "you're offline" before it is pressed. See `_connectivity/`.
  return (
    <AppShell me={viewer.me}>
      <ConnectivityProvider>
        <OfflineBanner />
        {children}
      </ConnectivityProvider>
    </AppShell>
  );
}
