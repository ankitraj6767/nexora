'use client';
import Link from 'next/link';
import { useState } from 'react';
import { exactCount, humanise, shortId } from '@/lib/format';
import type { Announcement } from '@/lib/types';
import { Panel, ErrorState } from '../Panel';
import { AnnouncementForm } from './AnnouncementForm';
import { WithdrawAnnouncement } from './WithdrawAnnouncement';
import { describeTarget, severityPillOf, statusPill } from './display';

/** Shared exact native snapshot. An ambiguous edit never leaves stale preview or withdrawal controls. */
export function AnnouncementDetail({ initial }: { initial: Announcement }) {
  const [item, setItem] = useState(initial);
  const [known, setKnown] = useState(true);
  const accept = (snapshot: Announcement) => {
    setItem(snapshot);
    setKnown(true);
  };
  const withdrawn = item.status === 'WITHDRAWN';

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">{known ? item.title : 'Announcement'}</h1>
        {known ? (
          <>
            <span className={severityPillOf(item.severity)}>{humanise(item.severity)}</span>
            <span className={statusPill(item.status)}>{humanise(item.status)}</span>
          </>
        ) : null}
        <Link href="/announcements" className="nx-btn-ghost ml-auto">
          All announcements
        </Link>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <Panel title="As viewers see it">
            {known ? (
              <div className="p-16">
                <p className="font-semibold text-text">{item.title}</p>
                <p className="mt-4 whitespace-pre-wrap text-sm text-text">{item.body}</p>
              </div>
            ) : (
              <ErrorState message="The current viewer preview could not be confirmed. Read the current announcement before another decision." />
            )}
          </Panel>

          {withdrawn ? null : (
            <Panel
              title="Edit"
              description="Review the current notice. Clearing the end time makes it run until withdrawn."
            >
              <AnnouncementForm
                existing={item}
                onCurrent={accept}
                onUnconfirmed={() => setKnown(false)}
              />
            </Panel>
          )}
        </div>

        <div className="min-w-0 space-y-24">
          <Panel title="Details">
            {known ? (
              <dl className="grid gap-12 p-16 text-sm">
                <Field label="Reaches">{describeTarget(item)}</Field>
                <Field label="Starts">{detailTimestamp(item.startsAt)}</Field>
                <Field label="Ends">
                  {item.endsAt ? detailTimestamp(item.endsAt) : 'Until withdrawn'}
                </Field>
                <Field label="Dismissible">{item.dismissible ? 'yes' : 'no'}</Field>
                <Field label="Dismissed by">
                  {item.dismissals === undefined ? '—' : `${exactCount(item.dismissals)} viewer(s)`}
                </Field>
                <Field label="Created">
                  {detailTimestamp(item.createdAt)} by{' '}
                  <span title={item.createdBy}>{shortId(item.createdBy)}</span>
                </Field>
                {item.updatedAt ? (
                  <Field label="Last edited">
                    {detailTimestamp(item.updatedAt)}
                    {item.updatedBy ? (
                      <>
                        {' '}
                        by <span title={item.updatedBy}>{shortId(item.updatedBy)}</span>
                      </>
                    ) : null}
                  </Field>
                ) : null}
                {item.withdrawnAt ? (
                  <Field label="Withdrawn">{detailTimestamp(item.withdrawnAt)}</Field>
                ) : null}
              </dl>
            ) : (
              <ErrorState message="Current detail is unavailable until the announcement is read again." />
            )}
          </Panel>

          {!known || withdrawn ? null : (
            <div className="nx-danger-zone space-y-12">
              <h2 className="text-base font-semibold text-text">Withdraw</h2>
              <WithdrawAnnouncement item={item} onCurrent={accept} />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd className="mt-2 text-text">{children}</dd>
    </div>
  );
}

/** Fixed zone keeps the exact native receipt identical during server render and hydration. */
function detailTimestamp(iso: string): string {
  return (
    new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(iso)) + ' UTC'
  );
}
