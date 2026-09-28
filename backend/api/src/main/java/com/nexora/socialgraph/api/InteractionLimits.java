package com.nexora.socialgraph.api;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/**
 * Temporary interaction limits: a victim-protective mode an account turns on for 1-28 days that limits comments,
 * direct messages and mentions from accounts that do not follow it and/or followed it in the last seven days.
 *
 * <p>Enforced where the interaction happens, through this port:
 * <ul>
 *   <li><b>comments</b> — a limited account's comment on the owner's post is held silently (approve or delete
 *       through the existing comment-approval routes), exactly like a restricted account's;</li>
 *   <li><b>messages</b> — a limited account's direct message goes to the owner's message requests;</li>
 *   <li><b>mentions</b> — a limited account's mention of the owner does not resolve and notifies nobody.</li>
 * </ul>
 *
 * <p>Always exempt: the owner, the owner's friends and accounts the owner follows — people they have chosen to hear
 * from are not who a brigade is made of. A block is decided elsewhere and first.
 *
 * <p>Expiry is enforced by the reads ({@code expires_at > now}), so a limit ends on its own with no job.
 */
public interface InteractionLimits {

    /** What a limit can cover. */
    enum Surface {
        COMMENTS, MESSAGES, MENTIONS
    }

    /** Whether {@code ownerId} has an active limit on {@code surface} that covers {@code actorId}. */
    boolean limits(UUID ownerId, UUID actorId, Surface surface);

    /**
     * The subset of {@code ownerIds} whose active limit on {@code surface} covers {@code actorId}. One read for
     * the limits, then per-owner edge checks only for the owners that actually have one.
     */
    Set<UUID> ownersLimiting(UUID actorId, Collection<UUID> ownerIds, Surface surface);
}
