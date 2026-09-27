import { getViewer } from '@/lib/viewer';
import { AppShell } from '../_shell/AppShell';
import { PublicShell } from '../_shell/PublicShell';

/**
 * Profiles, posts, pages, communities and events: the routes a shared link lands on.
 *
 * <h2>Why these are not in `(app)`</h2>
 * They used to be, and `(app)/layout.tsx` redirects anybody without a session to `/login` and marks the whole
 * segment `noindex`. So a public post shared to another site opened a sign-in screen, and no public profile
 * could ever be found through search — brief §83's "public profiles and posts are indexable" was unreachable
 * by construction. The API already answers these reads anonymously (and 404s anything that is not public), so
 * the only thing standing in the way was this app's own routing.
 *
 * <h2>Two shells, one route</h2>
 * A signed-in reader gets the ordinary app shell, so following a link from the feed does not feel like leaving
 * the product. An anonymous reader — or one whose session has lapsed — gets `PublicShell`, which ships none of
 * the app's navigation, realtime or rail JavaScript (brief §84).
 *
 * <h2>What an anonymous render may contain</h2>
 * Only what the API returned to an anonymous request, and each page additionally refuses to render non-public
 * content to an anonymous reader even if it were somehow returned. Indexability is decided per page from the
 * content's own audience, never inherited from here — see `lib/seo.ts`.
 *
 * Sub-routes that mean nothing without an account (`/c/[slug]/manage`, `/e/[eventId]/edit`,
 * `/u/[handle]/followers`, …) stay in `(app)`, behind its gate.
 */
export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  if (viewer.kind === 'signed-in') {
    return <AppShell me={viewer.me}>{children}</AppShell>;
  }
  return <PublicShell>{children}</PublicShell>;
}
