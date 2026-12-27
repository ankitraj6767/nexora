'use client';

import { useState } from 'react';
import Link from 'next/link';
import { humanise, shortId } from '@/lib/format';
import {
  mergeInvitationRevocations,
  type LabeledInvitationRevocation,
} from '@/lib/invitation-receipt';
import type { StaffInvitation, StaffInvitationStatus } from '@/lib/types';
import { Empty } from '../Panel';
import { Feedback } from '../Confirm';
import { RevokeInvitation } from './RevokeInvitation';

type RenderedInvitation = StaffInvitation & {
  dates: { created: string; expiry: string; roleExpiry: string; accepted: string; revoked: string };
};

/** Read-backed invitation list; only a confirmed terminal receipt may remove or update a stale row. */
export function InvitationList({
  rows,
  filter,
  meId,
}: {
  rows: readonly RenderedInvitation[];
  filter: StaffInvitationStatus | undefined;
  meId: string | undefined;
}) {
  const [receipts, setReceipts] = useState<ReadonlyMap<string, LabeledInvitationRevocation>>(
    new Map(),
  );
  const shown = mergeInvitationRevocations(rows, filter, receipts);

  return (
    <>
      {receipts.size ? (
        <div className="px-16 pt-12">
          <Feedback result={{ success: 'Invitation revoked. Its link no longer works.' }} />
        </div>
      ) : null}
      {shown.length === 0 ? (
        <Empty hint="This view shows at most 100 from the selected server list, not a full history.">
          {filter
            ? `No ${filter.toLowerCase()} invitations among the returned entries.`
            : 'No invitations returned.'}
        </Empty>
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((invitation) => (
            <InvitationRow
              key={invitation.id}
              invitation={invitation}
              meId={meId}
              receipt={receipts.get(invitation.id)}
              onRevoked={(receipt) => {
                setReceipts((current) => new Map(current).set(receipt.id, receipt));
              }}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function invitationPill(status: StaffInvitationStatus): string {
  switch (status) {
    case 'PENDING':
      return 'nx-pill-warning';
    case 'ACCEPTED':
      return 'nx-pill-success';
    default:
      return 'nx-pill-neutral';
  }
}

function InvitationRow({
  invitation,
  meId,
  receipt,
  onRevoked,
}: {
  invitation: RenderedInvitation;
  meId: string | undefined;
  receipt?: LabeledInvitationRevocation;
  onRevoked: (receipt: LabeledInvitationRevocation) => void;
}) {
  return (
    <li className="space-y-8 px-16 py-12 text-sm">
      <div className="flex flex-wrap items-center gap-8">
        <span className="font-medium text-text">{invitation.emailHint}</span>
        <span className="text-text-muted">as {humanise(invitation.role)}</span>
        <span className={invitationPill(invitation.status)}>{invitation.status}</span>
        <span className="text-text-muted">
          by{' '}
          <span title={invitation.invitedBy}>
            {invitation.invitedBy === meId ? 'you' : shortId(invitation.invitedBy)}
          </span>
        </span>
        <time className="ml-auto text-xs text-text-subtle" dateTime={invitation.createdAt}>
          {invitation.dates.created}
        </time>
      </div>
      <p className="whitespace-pre-wrap text-text">{invitation.justification}</p>
      <dl className="flex flex-wrap gap-16 text-xs text-text-muted">
        <div>
          <dt className="inline">
            Link {invitation.status === 'EXPIRED' ? 'expired' : 'expires'}:{' '}
          </dt>
          <dd className="inline">{invitation.dates.expiry}</dd>
        </div>
        <div>
          <dt className="inline">Role would expire: </dt>
          <dd className="inline">
            {invitation.grantExpiresAt ? invitation.dates.roleExpiry : 'never'}
          </dd>
        </div>
        {invitation.acceptedAt ? (
          <div>
            <dt className="inline">Accepted: </dt>
            <dd className="inline">
              {invitation.dates.accepted}
              {invitation.acceptedUserId ? (
                <>
                  {' by '}
                  <Link
                    href={`/users/${encodeURIComponent(invitation.acceptedUserId)}`}
                    className="nx-focusable rounded-sm text-accent-text underline"
                    title={invitation.acceptedUserId}
                  >
                    {shortId(invitation.acceptedUserId)}
                  </Link>
                </>
              ) : null}
            </dd>
          </div>
        ) : null}
        {invitation.approvalId ? (
          <div>
            <dt className="inline">Approval request: </dt>
            <dd className="inline">
              <Link
                href={`/approvals?status=ALL${
                  invitation.acceptedUserId
                    ? `&targetUserId=${encodeURIComponent(invitation.acceptedUserId)}`
                    : ''
                }`}
                className="nx-focusable rounded-sm text-accent-text underline"
                title={invitation.approvalId}
              >
                {shortId(invitation.approvalId)}
              </Link>
            </dd>
          </div>
        ) : null}
        {invitation.revokedAt ? (
          <div>
            <dt className="inline">Revoked: </dt>
            <dd className="inline">
              {receipt?.revokedAt === invitation.revokedAt
                ? receipt.revokedAtLabel
                : invitation.dates.revoked}
            </dd>
          </div>
        ) : null}
      </dl>
      {invitation.status === 'PENDING' ? (
        <details>
          <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
            Revoke…
          </summary>
          <div className="mt-8 rounded-md border border-border p-12">
            <RevokeInvitation invitation={invitation} onRevoked={onRevoked} />
          </div>
        </details>
      ) : null}
    </li>
  );
}
