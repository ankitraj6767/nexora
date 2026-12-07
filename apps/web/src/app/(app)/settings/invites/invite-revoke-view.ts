import type { InviteView } from '@/lib/types';

/** A revocation is irreversible. Never manufacture a timestamp for a bodyless confirmation. */
export function inviteRowAfterRevoke(
  row: InviteView,
  confirmedIds: ReadonlySet<string>,
): InviteView {
  if (!confirmedIds.has(row.id) || row.status === 'REVOKED') return row;
  return { ...row, status: 'REVOKED' };
}
