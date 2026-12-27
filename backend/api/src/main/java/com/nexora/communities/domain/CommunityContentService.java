package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityAnnouncementView;
import com.nexora.communities.api.CommunityRuleView;
import com.nexora.communities.infrastructure.AnnouncementRepository;
import com.nexora.communities.infrastructure.ModerationLogRepository;
import com.nexora.communities.infrastructure.RuleRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A community's own content: its rules, its announcements, and its moderation log.
 *
 * <p>One service for three things because they share an audience rule — moderators write, members read — and
 * because each is small enough that three classes would be three constructors and one idea. They are not merged
 * with {@link CommunityService}, which owns the community as an object; these are things <em>inside</em> it.
 *
 * <h2>Rules are readable by anybody who can see the community</h2>
 * Including a non-member looking at a {@code RESTRICTED} one. The rules are the terms somebody agrees to by
 * joining, and putting them behind membership would mean every member accepted terms they could not read. So
 * {@link #rules} asks only that the community be visible, while {@link #announcements} requires content access.
 *
 * <h2>Announcements exist so a community has a voice before posts do</h2>
 * Posting into a community is not wired yet — {@code posts_post.community_id} is in the schema and no endpoint
 * writes it. Announcements are real moderator-authored content that works without it, which is why a community
 * today is a usable thing rather than an empty shell waiting for a feature.
 */
@Service
public class CommunityContentService {

    private static final Logger log = LoggerFactory.getLogger(CommunityContentService.class);

    private static final int LOG_PAGE_MAX = 50;

    private final RuleRepository rules;
    private final AnnouncementRepository announcements;
    private final ModerationLogRepository moderationLogEntries;
    private final CommunityAuthority authority;
    private final CommunityProjector projector;
    private final CommunityModerationLog moderationLog;
    private final PrivacyDecisionService privacy;
    private final Clock clock;

    public CommunityContentService(RuleRepository rules,
                                  AnnouncementRepository announcements,
                                  ModerationLogRepository moderationLogEntries,
                                  CommunityAuthority authority,
                                  CommunityProjector projector,
                                  CommunityModerationLog moderationLog,
                                  PrivacyDecisionService privacy,
                                  Clock clock) {
        this.rules = rules;
        this.announcements = announcements;
        this.moderationLogEntries = moderationLogEntries;
        this.authority = authority;
        this.projector = projector;
        this.moderationLog = moderationLog;
        this.privacy = privacy;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ rules

    /** A community's rules, in display order. Readable by anybody who can see the community. */
    @Transactional(readOnly = true)
    public List<CommunityRuleView> rules(NexoraPrincipal actor, UUID communityId) {
        authority.resolve(actor, communityId);
        return projector.projectRules(rules.findForCommunity(communityId));
    }

    /**
     * Adds a rule at the end of the list. Moderator or owner.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a missing or over-long title, or when the community is
     *         already at {@link RuleEntity#MAX_PER_COMMUNITY}
     */
    @Transactional
    public CommunityRuleView addRule(NexoraPrincipal actor, UUID communityId, String title,
                                     String description) {
        authority.requireCurrentModeratorForMutation(actor, communityId);

        String cleanTitle = title == null ? "" : title.trim();
        if (cleanTitle.isBlank()) {
            throw NexoraException.validation("title", "REQUIRED", "Give the rule a title.");
        }
        if (cleanTitle.length() > RuleEntity.TITLE_MAX) {
            throw NexoraException.validation("title", "TOO_LONG",
                    "Rule titles can be up to %d characters.".formatted(RuleEntity.TITLE_MAX));
        }
        if (description != null && description.length() > RuleEntity.DESCRIPTION_MAX) {
            throw NexoraException.validation("description", "TOO_LONG",
                    "Rule descriptions can be up to %d characters."
                            .formatted(RuleEntity.DESCRIPTION_MAX));
        }
        if (rules.countForCommunity(communityId) >= RuleEntity.MAX_PER_COMMUNITY) {
            // The cap protects the enforcement path, not the database: a rule nobody reads cannot be the basis
            // of a fair decision, and forty rules is a list nobody reads.
            throw NexoraException.validation("rules", "TOO_MANY",
                    "A community can have up to %d rules.".formatted(RuleEntity.MAX_PER_COMMUNITY));
        }

        Short max = rules.findMaxSortOrder(communityId);
        Integer highWater = rules.currentHighWater(communityId);
        if (highWater == null) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        int highest = Math.max(highWater, max == null ? 0 : max);
        if (highest >= Short.MAX_VALUE) {
            throw NexoraException.validation("rules", "NUMBER_EXHAUSTED",
                    "This community has exhausted its stable rule numbers.");
        }
        int next = highest + 1;
        if (rules.advanceHighWater(communityId, next) != 1) {
            throw new NexoraException(ErrorCode.CONFLICT);
        }

        RuleEntity rule = RuleEntity.of(Uuid7.generate(), communityId, next, cleanTitle,
                trimToNull(description), clock.instant());
        rules.save(rule);

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.RULE_ADDED,
                ModerationLogEntity.TargetType.RULE, rule.getId(), cleanTitle);

        log.info("Rule {} added to community {} by {}", rule.getId(), communityId, actor.userId());
        return new CommunityRuleView(rule.getId(), rule.getSortOrder(), rule.getTitle(),
                rule.getDescription());
    }

    /** Edits a rule in place. Moderator or owner. */
    @Transactional
    public CommunityRuleView updateRule(NexoraPrincipal actor, UUID communityId, UUID ruleId,
                                        String title, String description) {
        authority.requireCurrentModeratorForMutation(actor, communityId);

        // Scoped lookup: the community id is in the query, so a moderator of one community cannot edit
        // another's rule by passing its id here.
        RuleEntity rule = rules.findInCommunity(communityId, ruleId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        String cleanTitle = title == null ? rule.getTitle() : title.trim();
        if (cleanTitle.isBlank() || cleanTitle.length() > RuleEntity.TITLE_MAX) {
            throw NexoraException.validation("title", "INVALID",
                    "Rule titles are 1 to %d characters.".formatted(RuleEntity.TITLE_MAX));
        }
        if (description != null && description.length() > RuleEntity.DESCRIPTION_MAX) {
            throw NexoraException.validation("description", "TOO_LONG",
                    "Rule descriptions can be up to %d characters."
                            .formatted(RuleEntity.DESCRIPTION_MAX));
        }

        rule.update(cleanTitle, description == null ? rule.getDescription() : trimToNull(description));
        rules.save(rule);

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.RULE_UPDATED,
                ModerationLogEntity.TargetType.RULE, ruleId, cleanTitle);

        return new CommunityRuleView(rule.getId(), rule.getSortOrder(), rule.getTitle(),
                rule.getDescription());
    }

    /**
     * Removes a rule. Moderator or owner.
     *
     * <p>The remaining rules are <b>not</b> renumbered. Renumbering would silently change what "rule 3" refers to,
     * and past moderation decisions cite these by position — a decision that said "removed under rule 3" would
     * start pointing at a different rule. A gap in the ordering is cosmetic; a decision that misquotes its own
     * grounds is not.
     */
    @Transactional
    public void removeRule(NexoraPrincipal actor, UUID communityId, UUID ruleId) {
        authority.requireCurrentModeratorForMutation(actor, communityId);
        RuleEntity rule = rules.findInCommunity(communityId, ruleId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        rules.delete(rule);

        moderationLog.record(communityId, actor.userId(), ModerationLogEntity.Action.RULE_REMOVED,
                ModerationLogEntity.TargetType.RULE, ruleId, rule.getTitle());
        log.info("Rule {} removed from community {} by {}", ruleId, communityId, actor.userId());
    }

    // ------------------------------------------------------------------ announcements

    /** A community's announcements, newest first. Requires content access. */
    @Transactional(readOnly = true)
    public List<CommunityAnnouncementView> announcements(NexoraPrincipal actor, UUID communityId,
                                                         Integer limit) {
        CommunityAuthority.Resolved resolved = authority.resolve(actor, communityId);
        resolved.requireContentAccess();

        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, AnnouncementEntity.MAX_PER_COMMUNITY);
        // The collection is capped at twenty by construction. Apply the ordinary reader gate before taking
        // the requested page, so hidden announcements cannot crowd all readable notices out of a short list.
        List<AnnouncementEntity> rows = announcements.findForCommunity(communityId, null, null,
                Limit.of(AnnouncementEntity.MAX_PER_COMMUNITY));
        List<AnnouncementEntity> visible = CommunityReaderPage.contextualRows(actor, rows, false,
                AnnouncementEntity::getCreatedBy, privacy);
        return projector.projectReadableAnnouncements(visible).stream().limit(size).toList();
    }

    /**
     * Posts an announcement. Moderator or owner.
     *
     * @param pinnedUntil when clients should stop giving it prominence. Null means until it is removed
     */
    @Transactional
    public CommunityAnnouncementView announce(NexoraPrincipal actor, UUID communityId, String body,
                                              Instant pinnedUntil) {
        authority.requireCurrentModeratorForMutation(actor, communityId);

        String cleanBody = body == null ? "" : body.trim();
        if (cleanBody.isBlank()) {
            throw NexoraException.validation("body", "REQUIRED", "Write the announcement.");
        }
        if (cleanBody.length() > AnnouncementEntity.BODY_MAX) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Announcements can be up to %d characters.".formatted(AnnouncementEntity.BODY_MAX));
        }
        if (announcements.countForCommunity(communityId) >= AnnouncementEntity.MAX_PER_COMMUNITY) {
            // Announcements are prominent by construction, so an unbounded list is a feed with no ranking and
            // no way out. The cap forces a moderator to remove one first, which is the decision a reader wants.
            throw NexoraException.validation("announcements", "TOO_MANY",
                    "Remove an older announcement first — a community can have up to %d."
                            .formatted(AnnouncementEntity.MAX_PER_COMMUNITY));
        }

        Instant now = clock.instant();
        if (pinnedUntil != null && !pinnedUntil.isAfter(now)) {
            throw NexoraException.validation("pinnedUntil", "IN_THE_PAST",
                    "Pick a future date, or leave it empty to pin it until you remove it.");
        }

        AnnouncementEntity announcement = AnnouncementEntity.of(Uuid7.generate(), communityId,
                cleanBody, actor.userId(), pinnedUntil, now);
        announcements.save(announcement);

        moderationLog.record(communityId, actor.userId(),
                ModerationLogEntity.Action.ANNOUNCEMENT_POSTED,
                ModerationLogEntity.TargetType.ANNOUNCEMENT, announcement.getId(), null);

        log.info("Announcement {} posted in community {} by {}", announcement.getId(), communityId,
                actor.userId());
        return projector.projectAnnouncements(List.of(announcement)).stream()
                .findFirst()
                .orElseThrow(() -> new NexoraException(ErrorCode.INTERNAL_ERROR));
    }

    /** Removes an announcement. Moderator or owner. */
    @Transactional
    public void removeAnnouncement(NexoraPrincipal actor, UUID communityId, UUID announcementId) {
        authority.requireCurrentModeratorForMutation(actor, communityId);
        AnnouncementEntity announcement = announcements.findInCommunity(communityId, announcementId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        announcements.delete(announcement);

        moderationLog.record(communityId, actor.userId(),
                ModerationLogEntity.Action.ANNOUNCEMENT_REMOVED,
                ModerationLogEntity.TargetType.ANNOUNCEMENT, announcementId, null);
        log.info("Announcement {} removed from community {} by {}", announcementId, communityId,
                actor.userId());
    }

    // ------------------------------------------------------------------ moderation log

    /**
     * The community's moderation log. Moderator or owner.
     *
     * <p>Visible to all of the community's moderators, which is the reason it exists: without a shared log,
     * co-moderators duplicate work and members accuse them of acting arbitrarily. Not visible to members — the
     * entries name people and carry notes written for colleagues.
     *
     * <p>This is not the platform audit trail. See {@link ModerationLogEntity}.
     */
    @Transactional(readOnly = true)
    public List<LogEntryView> moderationLog(NexoraPrincipal actor, UUID communityId, Integer limit) {
        return moderationLog(actor, communityId, limit, null, null);
    }

    /**
     * One page of the moderation log, older than a keyset position.
     *
     * <p>A bare array paged by {@code (before, beforeId)} — the last entry's {@code createdAt} and {@code id} —
     * rather than a signed cursor, matching the community timeline and keeping the response shape every client
     * already reads. Both halves are required together; either alone reads the first page, because a timestamp
     * without the id cannot break a tie between two entries written in the same instant.
     */
    @Transactional(readOnly = true)
    public List<LogEntryView> moderationLog(NexoraPrincipal actor, UUID communityId, Integer limit,
                                            Instant before, UUID beforeId) {
        authority.requireModerator(actor, communityId);
        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, LOG_PAGE_MAX);

        return moderationLogEntries.findForCommunity(communityId, before, beforeId, Limit.of(size)).stream()
                .map(entry -> new LogEntryView(
                        entry.getId(),
                        entry.getActorId(),
                        entry.getAction().name(),
                        entry.getTargetType() == null ? null : entry.getTargetType().name(),
                        entry.getTargetId(),
                        entry.getReason(),
                        entry.getCreatedAt()))
                .toList();
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    /** One moderation-log entry as a moderator sees it. */
    public record LogEntryView(
            UUID id,
            UUID actorId,
            String action,
            String targetType,
            UUID targetId,
            String reason,
            Instant createdAt
    ) {
    }
}
