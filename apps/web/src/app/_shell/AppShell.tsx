import Link from 'next/link';
import { brand } from '@nexora/design-tokens';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { nativeUnreadCount } from '@/lib/notification-unread';
import { signOut } from '../(auth)/actions';
import { RealtimeProvider } from '../(app)/RealtimeProvider';
import { NotificationsBadgeProvider, NotificationsLabel } from '../(app)/NotificationsLabel';
import { BarNav, RailNav, type NavItem } from './PrimaryNav';
import { RightRail } from './RightRail';
import { ReactionTypesProvider } from '../_post/reactions';
import { TranslationSettingsProvider } from '../_post/TranslationSettings';
import { loadTranslationSettings } from '../_post/translation-settings';

/**
 * The signed-in shell, shared by `(app)` (signed-in only) and `(public)` (profiles, posts, pages, communities
 * and events, which also render for anonymous readers in a lighter shell).
 *
 * Three columns at `xl` — navigation rail, content, right rail — two at `lg`, one below it with a bottom bar.
 *
 * <h2>Why the gate is not here</h2>
 * This component assumes a verified viewer and is handed one. Deciding *whether* there is one belongs to the
 * layouts: `(app)` redirects when there is not, `(public)` renders the public shell instead. Keeping the
 * decision out of the shell is what lets both use it without either inheriting the other's behaviour.
 *
 * <h2>Every destination points at a route that exists</h2>
 * That is still the rule, and still worth stating: a nav entry is the most confident possible promise that
 * something exists. What changed is the grouping — see `PrimaryNav.tsx` for the information-architecture
 * reasoning — not the membership.
 */
export async function AppShell({ me, children }: { me: ProfileView; children: React.ReactNode }) {
  const t = await getT();

  // The badge starts from the protected count, then receives realtime updates. No count on a
  // failed read is distinct from an authoritative zero.
  // The reaction vocabulary is platform configuration, identical for every viewer, so it may be cached; a
  // failure falls back to the picker's built-in default rather than costing the page.
  // Translation settings are off unless the deployment has a provider; a failure is also "off".
  const [unread, reactionTypes, translation] = await Promise.all([
    api<unknown>('/api/v1/notifications/unread-count', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    })
      .then(nativeUnreadCount)
      .catch(() => null),
    api<{ key?: string; sortOrder?: number }[]>('/api/v1/meta/reaction-types', {
      cache: 'force-cache',
    })
      .then((types) =>
        [...types]
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
          .map((type) => type.key)
          .filter((key): key is string => typeof key === 'string'),
      )
      .catch(() => []),
    loadTranslationSettings(),
  ]);

  const home: NavItem = { href: '/feed', label: t('nav.home') };
  const discover: NavItem = { href: '/discover', label: t('nav.discover') };
  const messages: NavItem = { href: '/messages', label: t('nav.messages'), prefix: true };
  const notifications: NavItem = {
    href: '/notifications',
    label: <NotificationsLabel label={t('nav.notifications')} />,
  };
  const communities: NavItem = { href: '/communities', label: t('nav.communities'), prefix: true };
  const saved: NavItem = { href: '/saved', label: t('nav.saved') };
  // `handle` is optional in the generated type because springdoc cannot infer non-nullability from a Java
  // record. It is always present in practice, but the Profile link is omitted rather than pointed at
  // `/u/undefined` if it ever is not — a dead link is worse than a missing one.
  const profile: NavItem[] = me.handle
    ? [{ href: `/u/${me.handle}`, label: t('nav.profile'), prefix: true }]
    : [];
  const secondary: NavItem[] = [
    { href: '/search', label: t('nav.search') },
    { href: '/stories', label: t('nav.stories'), prefix: true },
    { href: '/reels', label: t('nav.reels'), prefix: true },
    { href: '/pages', label: t('nav.pages'), prefix: true },
    { href: '/events', label: t('nav.events'), prefix: true },
    { href: '/requests', label: t('nav.requests') },
    { href: '/settings', label: t('nav.settings'), prefix: true },
  ];

  // Wide screens: brief §42's primary seven. Phones: the four most used, and everything else in "More".
  const railPrimary = [home, discover, messages, notifications, communities, saved, ...profile];
  const barPrimary = [home, discover, messages, notifications];
  const barMore = [communities, saved, ...profile, ...secondary];

  return (
    <RealtimeProvider key={me.userId}>
      <NotificationsBadgeProvider owner={me.userId ?? ''} initial={unread}>
        <ReactionTypesProvider types={reactionTypes} viewerId={me.userId}>
          <TranslationSettingsProvider settings={translation}>
            <div className="min-h-screen bg-background">
              <header className="sticky top-0 z-header h-header border-b border-border bg-surface/95 backdrop-blur">
                <div className="mx-auto flex h-full max-w-content items-center gap-16 px-16">
                  <Link
                    href="/feed"
                    className="nx-focusable rounded-md text-lg font-bold text-text"
                  >
                    {brand.name}
                  </Link>
                  <div className="ms-auto flex items-center gap-4">
                    {/*
                Search is in the header at every width rather than in either nav: it is a tool used from
                anywhere, not a place, and it is the one destination people reach for without knowing where
                it lives.
              */}
                    <Link href="/search" className="nx-btn-ghost px-12">
                      <span aria-hidden="true">⌕</span>
                      <span className="hidden sm:inline">{t('nav.search')}</span>
                      <span className="sr-only sm:hidden">{t('nav.search')}</span>
                    </Link>
                    {/*
                Sign-out is a form POST, not a link. A GET that mutates state can be triggered by a
                prefetch or an image tag, and "signed out by visiting a page" is a real bug class.
                Outside any <nav> on purpose: ending a session is an action, not a destination.
              */}
                    <form action={signOut}>
                      <button type="submit" className="nx-btn-ghost px-12">
                        {t('nav.signOut')}
                      </button>
                    </form>
                  </div>
                </div>
              </header>

              <div className="mx-auto flex max-w-content gap-24 px-16 py-24">
                {/*
            The rail is the "Main" navigation on wide screens and the bottom bar is on narrow ones. Only one is in
            the accessibility tree at any width (the other is display:none), so a screen-reader user is never
            offered the same landmark twice.
          */}
                <div className="hidden w-rail shrink-0 lg:block">
                  <div className="sticky top-[calc(theme(height.header)+24px)]">
                    <RailNav primary={railPrimary} more={secondary} />
                  </div>
                </div>

                {/* tabIndex={-1}: a <main> is not focusable by default, so the skip link would scroll
            without moving focus. See the note in (auth)/layout.tsx. */}
                <main id="main" tabIndex={-1} className="mx-auto w-full min-w-0 max-w-feed">
                  {children}
                </main>

                <RightRail />
              </div>

              <BarNav primary={barPrimary} more={barMore} />
            </div>
          </TranslationSettingsProvider>
        </ReactionTypesProvider>
      </NotificationsBadgeProvider>
    </RealtimeProvider>
  );
}
