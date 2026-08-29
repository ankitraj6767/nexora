import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Settings' };

/**
 * The settings hub.
 *
 * <h2>Only built sections are linked</h2>
 * Brief §43 lists eleven settings screens. Four exist. The other seven are named at the bottom as not
 * built rather than linked to a 404 or rendered as a greyed-out row that looks like a permissions
 * problem — §69 rules out fake affordances, and a settings screen is precisely where a user goes when
 * they are already worried about something, so a dead end here is worse than an admission.
 *
 * Each unbuilt entry says what is actually missing, because "coming soon" is not information.
 */

const SECTIONS = [
  {
    href: '/settings/profile',
    label: 'Profile',
    description: 'Your bio, pronouns, location, links, work and education.',
  },
  {
    href: '/settings/privacy',
    label: 'Privacy',
    description:
      'Who can see your profile and posts, who can message you, and how you can be found.',
  },
  {
    href: '/settings/blocked',
    label: 'Blocked accounts',
    description: 'Everyone you have blocked, and how to unblock them.',
  },
  {
    href: '/settings/account',
    label: 'Account and data',
    description: 'Download your data, deactivate, or delete your account.',
  },
] as const;

/**
 * Named, not linked. Each states the real reason, and each maps to a TODO.md entry.
 *
 * The distinction that matters: some of these have a working backend and no screen, and some have
 * neither. Telling a user "not built" when the capability genuinely does not exist is honest; saying it
 * when the API is sitting there working is a note to ourselves.
 */
const NOT_BUILT = [
  {
    label: 'Notifications',
    reason:
      'The preferences API exists and works, but there is no screen yet — and no push or email delivery, so only in-app notifications are affected today.',
  },
  {
    label: 'Security and sessions',
    reason:
      'Sessions, passkeys, two-factor and password changes all work on the API. Passkey enrolment has no screen in this app yet, though the sign-in flow supports it.',
  },
  {
    label: 'Appearance',
    reason:
      'Light and dark tokens are defined and the theme follows your system setting. A manual override is not wired up.',
  },
  {
    label: 'Language and region',
    reason:
      'Set from your locale at sign-up and not editable yet. Only English copy is written, though the formatting is locale-aware.',
  },
  {
    label: 'Accessibility',
    reason:
      'Reduced motion is already honoured automatically. There are no additional options to choose from yet.',
  },
] as const;

export default function SettingsPage() {
  return (
    <div className="space-y-24">
      <h1 className="text-xl">Settings</h1>

      <ul className="nx-card divide-y divide-border">
        {SECTIONS.map((section) => (
          <li key={section.href}>
            <Link
              href={section.href}
              className="nx-focusable flex items-center justify-between gap-16 p-16 hover:bg-surface-hover"
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-text">{section.label}</span>
                <span className="mt-2 block text-xs text-text-muted">{section.description}</span>
              </span>
              <span aria-hidden="true" className="shrink-0 text-text-subtle">
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <section aria-labelledby="not-built" className="space-y-8">
        <h2 id="not-built" className="text-base font-semibold">
          Not built yet
        </h2>
        <p className="text-xs text-text-muted">
          These are listed so you know where they will be, and what is missing. They are not links.
        </p>
        <ul className="nx-card divide-y divide-border">
          {NOT_BUILT.map((section) => (
            <li key={section.label} className="p-16">
              <p className="text-sm font-medium text-text-muted">{section.label}</p>
              <p className="mt-2 text-xs text-text-subtle">{section.reason}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
