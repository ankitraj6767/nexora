import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exactCount, humanise, shortId, timestamp } from '@/lib/format';
import { read } from '@/lib/read';
import type { Announcement } from '@/lib/types';
import { Panel, ReadFailure } from '../../Panel';
import { AnnouncementForm } from '../AnnouncementForm';
import { WithdrawAnnouncement } from '../WithdrawAnnouncement';
import { describeTarget, severityPillOf, statusPill } from '../display';

export const metadata: Metadata = { title: 'Announcement' };

/**
 * One announcement: what it says, who it reaches, how many dismissed it, and the edit and withdraw
 * controls.
 *
 * `dismissals` is only on this single read, not the list. A withdrawn announcement renders without the
 * editor, because the server refuses to edit one (`409`) and a form that can only fail is a fake button.
 */
export default async function AnnouncementPage({
  params,
}: {
  params: Promise<{ announcementId: string }>;
}) {
  const { announcementId } = await params;
  const result = await read<Announcement>(
    `/api/v1/admin/announcements/${encodeURIComponent(announcementId)}`,
  );
  if (result.status === 'not-found') {
    notFound();
  }
  if (result.status !== 'ok') {
    return (
      <Panel title="Announcement">
        <ReadFailure result={result} permission="admin:announcement:write" />
      </Panel>
    );
  }
  const item = result.data;
  const withdrawn = item.status === 'WITHDRAWN';

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">{item.title}</h1>
        <span className={severityPillOf(item.severity)}>{humanise(item.severity)}</span>
        <span className={statusPill(item.status)}>{humanise(item.status)}</span>
        <Link href="/announcements" className="nx-btn-ghost ml-auto">
          All announcements
        </Link>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <Panel title="As viewers see it">
            <div className="p-16">
              <p className="font-semibold text-text">{item.title}</p>
              <p className="mt-4 whitespace-pre-wrap text-sm text-text">{item.body}</p>
            </div>
          </Panel>

          {withdrawn ? null : (
            <Panel
              title="Edit"
              description="Every field is sent. Clearing the end time makes it run until withdrawn."
            >
              <AnnouncementForm existing={item} />
            </Panel>
          )}
        </div>

        <div className="min-w-0 space-y-24">
          <Panel title="Details">
            <dl className="grid gap-12 p-16 text-sm">
              <Field label="Reaches">{describeTarget(item)}</Field>
              <Field label="Starts">{timestamp(item.startsAt)}</Field>
              <Field label="Ends">{item.endsAt ? timestamp(item.endsAt) : 'Until withdrawn'}</Field>
              <Field label="Dismissible">{item.dismissible ? 'yes' : 'no'}</Field>
              <Field label="Dismissed by">
                {item.dismissals === undefined ? '—' : `${exactCount(item.dismissals)} viewer(s)`}
              </Field>
              <Field label="Created">
                {timestamp(item.createdAt)} by{' '}
                <span title={item.createdBy}>{shortId(item.createdBy)}</span>
              </Field>
              {item.updatedAt ? (
                <Field label="Last edited">
                  {timestamp(item.updatedAt)}
                  {item.updatedBy ? (
                    <>
                      {' '}
                      by <span title={item.updatedBy}>{shortId(item.updatedBy)}</span>
                    </>
                  ) : null}
                </Field>
              ) : null}
              {item.withdrawnAt ? (
                <Field label="Withdrawn">{timestamp(item.withdrawnAt)}</Field>
              ) : null}
            </dl>
          </Panel>

          {withdrawn ? null : (
            <div className="nx-danger-zone space-y-12">
              <h2 className="text-base font-semibold text-text">Withdraw</h2>
              <WithdrawAnnouncement id={item.id} title={item.title} />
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
