'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey, Translator } from '@/i18n/translate';
import { absoluteTime } from '@/lib/format';
import { inviteRowAfterRevoke } from './invite-revoke-view';
import type { InviteStatus, InviteView } from '@/lib/types';
import { CreateInviteForm } from './CreateInviteForm';
import { RevokeInviteButton } from './RevokeInviteButton';
import type { InviteListRead, InviteListRecovery } from './invite-readback';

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
function lifetime(t: Translator, invite: InviteView, locale: string): string | null {
  if (invite.revokedAt) {
    return t('invites.revokedOn', { date: absoluteTime(invite.revokedAt, locale) });
  }
  if (invite.status === 'REVOKED') return null;
  if (!invite.expiresAt) {
    return t('invites.noExpiry');
  }
  const date = absoluteTime(invite.expiresAt, locale);
  return invite.status === 'EXPIRED'
    ? t('invites.expiredOn', { date })
    : t('invites.expiresOn', { date });
}

// Keep pending bounded even if the client transport never settles. This is not a request retry.
const PRESENTATION_LIMIT_MS = 10_000;
type ReadTicket = {
  inviteId: string;
  basis: InviteListRead;
  recover: InviteListRecovery;
  path: string;
};
const finishWithoutRead = () => null;

function boundedRead(ticket: ReadTicket): ReturnType<InviteListRecovery> {
  return new Promise((finish) => {
    const timer = setTimeout(() => finish(null), PRESENTATION_LIMIT_MS);
    void Promise.resolve()
      .then(() => (scope() === ticket.path ? ticket.recover(ticket.inviteId) : null))
      .catch(finishWithoutRead)
      .then((page) => {
        clearTimeout(timer);
        finish(page);
      });
  });
}

function scope() {
  return window.location.pathname + window.location.search;
}

export function InviteLinksPanel({
  initial,
  owner,
  cursor,
  recover,
  locale,
}: {
  initial: InviteListRead;
  owner: { userId: string; binding: string } | null;
  cursor?: string;
  recover?: InviteListRecovery;
  locale: string;
}) {
  const t = useT();
  const [revokedIds, setRevokedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [ticket, setTicket] = useState<ReadTicket | null>(null);
  const [refreshed, setRefreshed] = useState<{ ticket: ReadTicket; value: InviteListRead } | null>(
    null,
  );
  const started = useRef<{ ticket: ReadTicket; result: ReturnType<InviteListRecovery> } | null>(
    null,
  );
  const active = ticket?.basis === initial && ticket.recover === recover ? ticket : null;
  const completed = active !== null && refreshed?.ticket === active ? refreshed.value : null;
  const pending = active !== null && completed === null;
  const { page, error } = completed ?? initial;

  useEffect(() => {
    if (active?.path !== scope()) return;
    // The form has already committed its one-time link. Read only metadata and never repeat mint.
    if (started.current?.ticket !== active) {
      started.current = { ticket: active, result: boundedRead(active) };
    }
    let observing = true;
    void started.current.result.then((page) => {
      if (!observing || scope() !== active.path) return;
      const value: InviteListRead = page ? { page } : { page: null, error: t('invites.loadError') };
      setRefreshed({ ticket: active, value });
    });
    return () => {
      observing = false;
    };
  }, [active, t]);

  return (
    <>
      {owner ? (
        <CreateInviteForm
          owner={owner}
          onCreated={
            recover
              ? (inviteId) => setTicket({ inviteId, basis: initial, recover, path: scope() })
              : undefined
          }
        />
      ) : null}
      <section aria-labelledby="invites-list-title" className="space-y-12">
        <h2 id="invites-list-title" className="text-base font-semibold">
          {t('invites.listTitle')}
        </h2>

        {pending ? <p role="status">{t('common.loading')}</p> : null}

        {!pending && error ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-base text-text">{error}</p>
            {!completed ? (
              <Link href="/settings/invites" className="nx-btn-secondary mt-16">
                {t('common.retry')}
              </Link>
            ) : null}
          </div>
        ) : null}

        {!pending && page?.items.length === 0 ? (
          <div className="nx-card p-32 text-center">
            <h3 className="text-lg">{t('invites.empty')}</h3>
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {t('invites.emptyBody')}
            </p>
          </div>
        ) : null}

        {!pending && page && page.items.length > 0 ? (
          <>
            <ul className="nx-card divide-y divide-border">
              {page.items.map((record) => {
                // A freshly minted row may still come from the earlier owner
                // read when Flight returns the new page. A confirmed revoke for
                // its exact UUID must dominate that stale local snapshot.
                const invite = inviteRowAfterRevoke(record, revokedIds);
                const duration = lifetime(t, invite, locale);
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
                      {duration ? (
                        <>
                          <span aria-hidden="true"> · </span>
                          {duration}
                        </>
                      ) : null}
                    </p>
                    {status === 'ACTIVE' && owner ? (
                      <RevokeInviteButton
                        inviteId={invite.id}
                        owner={owner}
                        cursor={cursor}
                        onRevoked={() => setRevokedIds((prior) => new Set(prior).add(invite.id))}
                      />
                    ) : null}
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
    </>
  );
}
