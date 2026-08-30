package com.nexora.platform.account;


import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * The last step of a deletion: replace the account with a pseudonymous record that it existed.
 *
 * <p>Separate from {@link AccountErasure} because it is not a participant. Every participant runs in an arbitrary
 * order within its band and may run twice; this runs exactly once, last, and needs the complete list of what every
 * participant retained — which by definition does not exist until they have all finished.
 *
 * <h2>Why a tombstone at all, when the point is deletion</h2>
 * Three questions survive the account and cannot be answered by nothing:
 *
 * <ul>
 *   <li><b>Did this deletion happen, and when?</b> Needed to demonstrate the request was honoured. The deletion
 *       request row answers it too, but that row is in another module and subject to its own retention.</li>
 *   <li><b>Is this restore about to resurrect somebody we erased?</b> A backup taken before a deletion contains the
 *       data. {@code backup_horizon} is the date after which no live backup can, which is what makes it safe to
 *       stop replaying the deletion.</li>
 *   <li><b>Is this new registration the same person we banned?</b> {@code ban_signal_flags} carries that forward
 *       without carrying the person forward.</li>
 * </ul>
 *
 * <p>None of it is plaintext. The identifier is {@code HMAC(userId, pseudonymisationKey)} with a key that is never
 * exported, so the record cannot be walked back to a person even by someone holding the whole table — which is the
 * difference between a pseudonymous record and a quiet copy of the account.
 */
public interface AccountTombstone {

    /**
     * Writes the tombstone and removes the account row.
     *
     * <p>One method rather than two, because the intermediate state is the dangerous one. An account row deleted
     * with no tombstone is a deletion with no record; a tombstone with the account row still present is an account
     * that reads as deleted while still being able to be looked up. Both operations belong to the same transaction
     * and the same decision.
     *
     * <p>Idempotent: re-sealing an already-sealed account updates the existing tombstone rather than failing on the
     * primary key. The saga can be retried after a crash between the two writes.
     *
     * @throws com.nexora.platform.error.NexoraException {@code USER_NOT_FOUND} only when neither the account nor a
     *         tombstone exists — which means this is being called for an id that was never an account
     */
    void seal(SealCommand command);

    /**
     * @param requestedAt    when the person asked. Not when we acted — the retention clocks that matter to them run
     *                       from the request
     * @param backupHorizon  the date the last backup containing their data expires. Stated in the completion
     *                       notice, because "deleted" and "deleted including from backups" are different claims and
     *                       only the second is what people mean
     * @param retained       everything every participant kept, with reasons. Stored on the tombstone so that the
     *                       answer to "what did we keep about this person" survives even if the deletion request
     *                       row is later pruned
     */
    record SealCommand(
            UUID userId,
            UUID deletionRequestId,
            Instant requestedAt,
            Instant completedAt,
            LocalDate backupHorizon,
            List<AccountErasure.Retention> retained
    ) {
    }
}
