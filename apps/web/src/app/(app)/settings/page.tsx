import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.title') };
}

/**
 * The settings hub.
 *
 * <h2>Only built sections are linked</h2>
 * Brief §43 lists eleven settings screens. Every one linked here exists and is wired to a real endpoint or,
 * for the per-device ones (appearance, accessibility), a real cookie the server applies. There used to be a
 * "Not built yet" list under this one; Accessibility was its last entry, and it moved up when
 * `/settings/accessibility` landed, so the list is gone rather than kept empty.
 */
const SECTIONS: { href: string; label: MessageKey; description: MessageKey }[] = [
  { href: '/settings/profile', label: 'settings.profile', description: 'settings.profileDesc' },
  {
    href: '/settings/interests',
    label: 'settings.interests',
    description: 'settings.interestsDesc',
  },
  { href: '/scheduled', label: 'settings.scheduled', description: 'settings.scheduledDesc' },
  { href: '/archive', label: 'settings.archive', description: 'settings.archiveDesc' },
  { href: '/settings/privacy', label: 'settings.privacy', description: 'settings.privacyDesc' },
  { href: '/settings/security', label: 'settings.security', description: 'settings.securityDesc' },
  {
    href: '/settings/notifications',
    label: 'settings.notifications',
    description: 'settings.notificationsDesc',
  },
  { href: '/settings/language', label: 'settings.language', description: 'settings.languageDesc' },
  {
    href: '/settings/appearance',
    label: 'settings.appearance',
    description: 'settings.appearanceDesc',
  },
  {
    href: '/settings/accessibility',
    label: 'settings.accessibility',
    description: 'settings.accessibilityDesc',
  },
  {
    href: '/settings/data-saver',
    label: 'settings.dataSaver',
    description: 'settings.dataSaverDesc',
  },
  { href: '/settings/standing', label: 'settings.standing', description: 'settings.standingDesc' },
  { href: '/settings/invites', label: 'settings.invites', description: 'settings.invitesDesc' },
  {
    href: '/settings/muted-words',
    label: 'settings.mutedWords',
    description: 'settings.mutedWordsDesc',
  },
  {
    href: '/settings/interaction-limits',
    label: 'settings.interactionLimits',
    description: 'settings.interactionLimitsDesc',
  },
  { href: '/settings/blocked', label: 'settings.blocked', description: 'settings.blockedDesc' },
  { href: '/settings/muted', label: 'settings.muted', description: 'settings.mutedDesc' },
  {
    href: '/settings/restricted',
    label: 'settings.restricted',
    description: 'settings.restrictedDesc',
  },
  {
    href: '/settings/close-friends',
    label: 'settings.closeFriends',
    description: 'settings.closeFriendsDesc',
  },
  { href: '/settings/account', label: 'settings.account', description: 'settings.accountDesc' },
];

export default async function SettingsPage() {
  const t = await getT();
  return (
    <div className="space-y-24">
      <h1 className="text-xl">{t('settings.title')}</h1>

      <ul className="nx-card divide-y divide-border">
        {SECTIONS.map((section) => (
          <li key={section.href}>
            <Link
              href={section.href}
              className="nx-focusable flex items-center justify-between gap-16 p-16 hover:bg-surface-hover"
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-text">{t(section.label)}</span>
                <span className="mt-2 block text-xs text-text-muted">{t(section.description)}</span>
              </span>
              {/* Points "forward", which is leftwards in a right-to-left layout. */}
              <span
                aria-hidden="true"
                className="inline-block shrink-0 text-text-subtle rtl:-scale-x-100"
              >
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
