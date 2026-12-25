import Link from 'next/link';
import type { Translator } from '@/i18n/translate';

/** The tray holds both incoming invitations and outgoing requests, so it remains discoverable even
 * if the incoming-only count is zero or unavailable. Only confirmed positive counts get a badge. */
export function CommunityInvitationLink({ pending, t }: { pending: number | null; t: Translator }) {
  return (
    <Link
      href="/communities/invites"
      prefetch={false}
      className="nx-focusable nx-card flex items-center gap-12 p-12 transition-colors duration-fast hover:bg-surface-hover"
    >
      {pending !== null && pending > 0 ? (
        <span
          aria-hidden="true"
          className="flex size-40 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-sm font-semibold text-accent-text"
        >
          {pending > 99 ? '99+' : pending}
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-text">
          {pending !== null && pending > 0
            ? t('communities.invitations', { count: pending })
            : t('communities.inviteTrayTitle')}
        </span>
        <span className="block text-xs text-text-muted">{t('communities.inviteTrayHint')}</span>
        {pending === null ? (
          <span className="block text-xs text-text-muted">
            {t('communities.inviteCountUnavailable')}
          </span>
        ) : null}
      </span>
      <span aria-hidden="true" className="shrink-0 text-text-subtle">
        →
      </span>
    </Link>
  );
}
