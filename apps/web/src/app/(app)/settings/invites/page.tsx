import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import type { InviteStatus, InviteView, Page } from '@/lib/types';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey, Translator } from '@/i18n/translate';
import { CreateInviteForm } from './CreateInviteForm';
import { RevokeInviteButton } from './RevokeInviteButton';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('invites.title') };
}

const STATUS_STYLES: Record<InviteStatus, string> = {
  ACTIVE: 'bg-success-subtle text-success',
  REVOKED: 'bg-danger-subtle text-danger',
  EXPIRED: 'bg-surface-sunken text-text-muted',
  EXHAUSTED: 'bg-warning-subtle text-warning',
};

const STATUS_LABELS: Record<InviteStatus, MessageKey> = {
  ACTIVE: 'invites.status.ACTIVE',
  REVOKED: 'invites.status.REVOKED',
  EXPIRED: 'invites.status.EXPIRED',
  EXHAUSTED: 'invites.status.EXHAUSTED',
};

function isStatus(value: string): value is InviteStatus {
  return value in STATUS_LABELS;
}

/** The line under a link: when it ends (or ended), or when it was revoked. */
function lifetime(t: Translator, invite: InviteView, locale: string): string {
  if (invite.revokedAt) {
    return t('invites.revokedOn', { date: absoluteTime(invite.revokedAt, locale) });
  }
  if (!invite.expiresAt) {
    return t('invites.noExpiry');
  }
  const date = absoluteTime(invite.expiresAt, locale);
  return invite.status === 'EXPIRED'
    ? t('invites.expiredOn', { date })
    : t('invites.expiresOn', { date });
}

/**
 * The viewer's invite links — `GET /api/v1/invites`, newest first, as a cursor `Page`.
 *
 * Paged by `?cursor=` like `/scheduled`, so "More" is a plain link that works before hydration. The list never
 * has a token to show (only its hash is stored), which is why the create form is the only place a URL appears.
 */
export default async function InvitesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);

  let page: Page<InviteView> | null = null;
  let error: string | null = null;
  try {
    const query = new URLSearchParams({ limit: '20' });
    if (cursor) {
      query.set('cursor', cursor);
    }
    page = await api<Page<InviteView>>(`/api/v1/invites?${query.toString()}`);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('invites.loadError');
  }

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('invites.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('invites.lead', { brand: brand.name })}</p>
      </div>

      <CreateInviteForm />

      <section aria-labelledby="invites-list-title" className="space-y-12">
        <h2 id="invites-list-title" className="text-base font-semibold">
          {t('invites.listTitle')}
        </h2>

        {error ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-base text-text">{error}</p>
            <Link href="/settings/invites" className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </Link>
          </div>
        ) : null}

        {page && page.items.length === 0 ? (
          <div className="nx-card p-32 text-center">
            <h3 className="text-lg">{t('invites.empty')}</h3>
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {t('invites.emptyBody')}
            </p>
          </div>
        ) : null}

        {page && page.items.length > 0 ? (
          <>
            <ul className="nx-card divide-y divide-border">
              {page.items.map((invite) => {
                const status: InviteStatus = isStatus(invite.status) ? invite.status : 'EXPIRED';
                return (
                  <li key={invite.id} className="space-y-8 p-16">
                    <div className="flex flex-wrap items-center gap-8">
                      <span
                        className={`shrink-0 rounded-full px-8 py-2 text-2xs font-medium ${STATUS_STYLES[status]}`}
                      >
                        {t(STATUS_LABELS[status])}
                      </span>
                      <span className="text-sm font-medium text-text">
                        {invite.maxUses
                          ? t('invites.usesLimited', {
                              count: invite.useCount,
                              max: invite.maxUses,
                            })
                          : t('invites.usesUnlimited', { count: invite.useCount })}
                      </span>
                    </div>
                    <p className="text-xs text-text-muted">
                      <time dateTime={invite.createdAt}>
                        {t('invites.createdOn', { date: absoluteTime(invite.createdAt, locale) })}
                      </time>
                      <span aria-hidden="true"> · </span>
                      {lifetime(t, invite, locale)}
                    </p>
                    {status === 'ACTIVE' ? <RevokeInviteButton inviteId={invite.id} /> : null}
                  </li>
                );
              })}
            </ul>

            <p className="text-xs text-text-subtle">{t('invites.notShownAgain')}</p>

            {page.nextCursor ? (
              <div className="flex justify-center pb-32">
                <Link
                  href={`/settings/invites?cursor=${encodeURIComponent(page.nextCursor)}`}
                  className="nx-btn-secondary"
                >
                  {t('common.more')}
                </Link>
              </div>
            ) : (
              <p className="pb-32 text-center text-sm text-text-muted">{t('common.endOfList')}</p>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
