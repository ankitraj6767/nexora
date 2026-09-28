'use client';

import { humanise } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { StaffInvitation } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { revokeInvitation } from './actions';

/**
 * Withdraws one pending invitation. `DELETE /admin/staff/invitations/{id}` with the justification header.
 *
 * Not step-up protected on the server — withdrawing access is the safe direction — so no step-up guard.
 * The grant ceiling still applies: an invitation to a role at or above yours is refused by the server.
 */
export function RevokeInvitation({ invitation }: { invitation: StaffInvitation }) {
  return (
    <NoteAction
      label="Revoke invitation"
      title={`Revoke the ${humanise(invitation.role)} invitation for ${invitation.emailHint}?`}
      confirmLabel="Revoke"
      tone="danger"
      noteLabel="Why"
      hint="Needs admin:staff:create. The link stops working at once; nothing is granted."
      minLength={JUSTIFICATION_MIN}
      maxLength={REASON_MAX}
      pendingLabel="Revoking…"
      consequence={
        <p>
          The link mailed to {invitation.emailHint} stops working immediately. To invite them again,
          send a new invitation.
        </p>
      }
      run={(note) => revokeInvitation(invitation.id, note)}
    />
  );
}
