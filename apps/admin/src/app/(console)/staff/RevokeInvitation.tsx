'use client';

import { useRef, useState } from 'react';
import { humanise } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { StaffInvitation } from '@/lib/types';
import {
  invitationRevocation,
  INVITATION_REVOCATION_UNCONFIRMED,
  type LabeledInvitationRevocation,
} from '@/lib/invitation-receipt';
import { NoteAction } from '../NoteAction';
import { revokeInvitation } from './actions';

/**
 * Withdraws one pending invitation. `DELETE /admin/staff/invitations/{id}` with the justification header.
 *
 * Not step-up protected on the server — withdrawing access is the safe direction — so no step-up guard.
 * The grant ceiling still applies: an invitation to a role at or above yours is refused by the server.
 */
export function RevokeInvitation({
  invitation,
  onRevoked,
}: {
  invitation: StaffInvitation;
  onRevoked: (receipt: LabeledInvitationRevocation) => void;
}) {
  const [unconfirmed, setUnconfirmed] = useState(false);
  const blocked = useRef(false);
  const inFlight = useRef(false);

  function needsReadback() {
    blocked.current = true;
    setUnconfirmed(true);
    return { error: INVITATION_REVOCATION_UNCONFIRMED };
  }

  return (
    <>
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
            The link mailed to {invitation.emailHint} stops working immediately. To invite them
            again, send a new invitation.
          </p>
        }
        disabled={unconfirmed}
        run={async (note) => {
          if (blocked.current || inFlight.current) return {};
          inFlight.current = true;
          try {
            const result = await revokeInvitation(invitation.id, note);
            if (result.invitationRevocationUnconfirmed) return needsReadback();
            if (result.success) {
              const receipt = invitationRevocation(
                result.confirmedInvitationRevocation,
                invitation.id,
              );
              const label = result.confirmedInvitationRevocation?.revokedAtLabel;
              if (!receipt || typeof label !== 'string' || !label.trim()) return needsReadback();
              blocked.current = true;
              onRevoked({ ...receipt, revokedAtLabel: label });
              return {};
            }
            return result;
          } catch {
            return needsReadback();
          } finally {
            inFlight.current = false;
          }
        }}
      />
      {unconfirmed ? (
        <button
          type="button"
          className="nx-btn-secondary mt-8"
          onClick={() => window.location.reload()}
        >
          Reload invitations
        </button>
      ) : null}
    </>
  );
}
