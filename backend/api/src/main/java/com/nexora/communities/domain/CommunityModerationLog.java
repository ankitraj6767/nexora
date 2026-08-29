package com.nexora.communities.domain;

import com.nexora.communities.infrastructure.ModerationLogRepository;
import com.nexora.platform.id.Uuid7;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.UUID;

/**
 * Writes a community's own moderation log.
 *
 * <p>One collaborator rather than each service inserting its own rows, so that every entry has the same shape and
 * so adding a field later is one change. There are eight call sites across four services; eight hand-written
 * inserts would be eight chances to omit the reason or mislabel the target.
 *
 * <h2>It joins the caller's transaction, and that is the right choice here</h2>
 * The opposite of {@code NotificationService.notify}, which runs {@code REQUIRES_NEW} so one bad recipient cannot
 * fail an event. A log entry is different: it describes an action that is being committed in this transaction, and
 * an entry for an action that rolled back is a record of something that did not happen. So if the action fails the
 * entry goes with it.
 *
 * <p>The converse — a log write failing and taking a successful action down with it — is accepted deliberately.
 * The whole value of a co-moderator log is that a moderator can trust it is complete; a best-effort log is one
 * nobody can reason from, and the cases where it silently dropped an entry are exactly the cases somebody is
 * arguing about.
 *
 * <h2>This is not the platform audit trail</h2>
 * No hash chain, no append-only trigger, no protection from a community owner who also has database access
 * through some other route. It is a work log for volunteers coordinating with each other, and it must never be
 * cited as evidence in a platform enforcement decision — see {@link ModerationLogEntity} for why that
 * distinction matters.
 */
@Component
public class CommunityModerationLog {

    private static final Logger log = LoggerFactory.getLogger(CommunityModerationLog.class);

    private final ModerationLogRepository entries;
    private final Clock clock;

    public CommunityModerationLog(ModerationLogRepository entries, Clock clock) {
        this.entries = entries;
        this.clock = clock;
    }

    /**
     * Records one action.
     *
     * @param reason optional moderator note. Truncated rather than rejected: refusing an over-long note would
     *               fail the moderation action itself, and losing the tail of a note is a far smaller harm than
     *               a ban that could not be applied because its explanation was too long
     */
    @Transactional
    public void record(UUID communityId, UUID actorId, ModerationLogEntity.Action action,
                       ModerationLogEntity.TargetType targetType, UUID targetId, String reason) {
        entries.save(ModerationLogEntity.of(Uuid7.generate(), communityId, actorId, action,
                targetType, targetId, truncate(reason), clock.instant()));
        log.debug("Community {} log: {} by {} on {}", communityId, action, actorId, targetId);
    }

    private static String truncate(String reason) {
        if (reason == null) {
            return null;
        }
        String trimmed = reason.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        return trimmed.length() <= ModerationLogEntity.REASON_MAX
                ? trimmed
                : trimmed.substring(0, ModerationLogEntity.REASON_MAX);
    }
}
