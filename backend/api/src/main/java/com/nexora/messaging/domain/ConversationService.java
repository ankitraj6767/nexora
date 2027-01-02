package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.MessageRequestState;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Conversations: creating them, listing them, and managing groups.
 *
 * <h2>Opening a conversation is idempotent, and has to be</h2>
 * {@link #openDirect} looks up the canonical {@code direct_key} first and returns the existing conversation if
 * there is one. Two simultaneous taps on "Message" would otherwise create two conversations between the same pair,
 * splitting the history in half and leaving one of the two threads permanently orphaned. The unique index is the
 * real guarantee — the read is the fast path, and the {@link DataIntegrityViolationException} catch is what makes
 * the race correct rather than merely unlikely.
 *
 * <h2>Creating a conversation is not permission to be heard</h2>
 * A conversation always opens. What the {@code WHO_CAN_MESSAGE} gate decides is whether the first message is
 * <em>delivered</em> or lands in the recipient's requests queue — see {@link MessageService}. That separation is
 * deliberate: refusing to create the conversation would tell the sender they have been filtered, and the whole
 * value of a silent request queue is that it gives a spammer no signal to react to.
 *
 * <p>The one thing that does refuse outright is a block, and a previous decline. Both are enforced here rather
 * than at send time, because letting somebody open a thread they can never be heard in wastes their effort and
 * creates a row that looks to them like a conversation.
 */
@Service
public class ConversationService {

    private static final Logger log = LoggerFactory.getLogger(ConversationService.class);

    /**
     * Hard ceiling on group size.
     *
     * <p>Not a technical limit — the participant table would take far more. It is a moderation limit: a group is a
     * broadcast surface, and a 5,000-person group with no approval queue and no moderation tooling is a spam
     * channel with a friendly name. Communities are the right shape for anything larger, and they have the tooling.
     */
    public static final int MAX_GROUP_MEMBERS = 256;

    /** How many conversations the inbox returns per page before the caller's limit applies. */
    private static final int INBOX_PAGE_MAX = 50;

    /** Bound on the global unread badge scan. Above this the badge says "lots" rather than a number. */
    private static final int UNREAD_BADGE_SCAN = 200;

    private final ConversationRepository conversations;
    private final ParticipantRepository participants;
    private final MessageRepository messages;
    private final MessageRequestRepository requests;
    private final ConversationMembership membership;
    private final ConversationProjector projector;
    private final PrivacyDecisionService privacy;
    private final SocialGraph socialGraph;
    private final AccountDirectory accounts;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;
    private final NexoraProperties.Limits limits;
    private final com.nexora.platform.pagination.SignedCursor cursors;
    /**
     * The global unread badge cache ({@code unread:conversations:<userId>}, 30 s); null means uncached. See
     * {@link com.nexora.platform.cache.UnreadCounts}.
     */
    private final com.nexora.platform.cache.CachePort cache;

    public ConversationService(ConversationRepository conversations,
                              ParticipantRepository participants,
                              MessageRepository messages,
                              MessageRequestRepository requests,
                              ConversationMembership membership,
                              ConversationProjector projector,
                              PrivacyDecisionService privacy,
                              SocialGraph socialGraph,
                              AccountDirectory accounts,
                              RateLimiter rateLimiter,
                              DomainEventPublisher events,
                              Clock clock,
                              NexoraProperties properties) {
        this(conversations, participants, messages, requests, membership, projector, privacy, socialGraph, accounts,
                rateLimiter, events, clock, properties, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ConversationService(ConversationRepository conversations,
                              ParticipantRepository participants,
                              MessageRepository messages,
                              MessageRequestRepository requests,
                              ConversationMembership membership,
                              ConversationProjector projector,
                              PrivacyDecisionService privacy,
                              SocialGraph socialGraph,
                              AccountDirectory accounts,
                              RateLimiter rateLimiter,
                              DomainEventPublisher events,
                              Clock clock,
                              NexoraProperties properties,
                              com.nexora.platform.cache.CachePort cache) {
        this.cache = cache;
        this.conversations = conversations;
        this.participants = participants;
        this.messages = messages;
        this.requests = requests;
        this.membership = membership;
        this.projector = projector;
        this.privacy = privacy;
        this.socialGraph = socialGraph;
        this.accounts = accounts;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
        this.limits = properties.limits();
        this.cursors = new com.nexora.platform.pagination.SignedCursor(properties, clock);
    }

    // ------------------------------------------------------------------ direct

    /**
     * Opens or returns the one-to-one conversation with another account.
     *
     * @throws NexoraException {@code USER_NOT_FOUND} for an unknown, invisible or blocking account;
     *         {@code MESSAGE_NOT_PERMITTED} when the pair has a declined request; {@code UNPROCESSABLE} for self
     */
    @Transactional
    public ConversationView openDirect(NexoraPrincipal actor, UUID otherUserId) {
        UUID selfId = actor.userId();
        if (selfId.equals(otherUserId)) {
            // A note-to-self conversation is a reasonable feature and is not this one. Refusing explicitly beats
            // creating a conversation whose direct_key is a pair of identical ids.
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        // The profile gate first, which is also the block check: canViewProfile denies a blocked pair in either
        // direction with USER_NOT_FOUND, so a blocked account cannot be messaged and cannot be probed for.
        if (privacy.canViewProfile(actor, otherUserId).isDenied()) {
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }

        // A decline is permanent and silent. Enforced here so the requester cannot reopen the thread by tapping
        // "Message" again, which would make the decline decorative.
        if (requests.existsDeclinedBetween(selfId, otherUserId)) {
            log.debug("Direct conversation refused between {} and {}: prior decline", selfId, otherUserId);
            throw new NexoraException(ErrorCode.MESSAGE_NOT_PERMITTED);
        }

        String directKey = ConversationEntity.directKeyFor(selfId, otherUserId);
        Optional<ConversationEntity> existing = conversations.findByDirectKey(directKey);
        if (existing.isPresent()) {
            return projectOne(actor, existing.get());
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.CONVERSATION_CREATE,
                RateLimiter.userKey(selfId));

        Instant now = clock.instant();
        ConversationEntity conversation =
                ConversationEntity.direct(Uuid7.generate(), selfId, otherUserId, selfId, now);

        try {
            conversations.saveAndFlush(conversation);
        } catch (DataIntegrityViolationException e) {
            // The other side created it between our read and our write. The unique partial index on direct_key is
            // what makes this safe: re-read and return theirs rather than surfacing a conflict the user cannot act
            // on. Flushed above precisely so the violation surfaces here and not at commit.
            log.debug("Direct conversation race for {}; returning the existing row", directKey);
            return conversations.findByDirectKey(directKey)
                    .map(found -> projectOne(actor, found))
                    .orElseThrow(() -> new NexoraException(ErrorCode.CONFLICT));
        }

        participants.save(ParticipantEntity.member(conversation.getId(), selfId, now));
        participants.save(ParticipantEntity.member(conversation.getId(), otherUserId, now));

        events.publish(new MessagingEvents.ConversationCreated(
                Uuid7.generate(), conversation.getId(), conversation.getType().name(),
                selfId, List.of(selfId, otherUserId), now));

        log.info("Direct conversation {} opened by {}", conversation.getId(), selfId);
        return projectOne(actor, conversation);
    }

    // ------------------------------------------------------------------ group

    /**
     * Creates a group.
     *
     * <p>Members are filtered, not rejected. Anybody who blocks the creator, or whose
     * {@code WHO_CAN_ADD_TO_GROUP} does not admit them, is silently left out — and the creator is told how many
     * were omitted rather than which. Naming them would report the setting back to somebody it was set against,
     * and failing the whole call over one unaddable member would lose the group and the title the user typed.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a missing title or an empty resulting membership
     */
    @Transactional
    public GroupCreated createGroup(NexoraPrincipal actor, String title, List<UUID> memberIds) {
        UUID creatorId = actor.userId();
        String cleanTitle = title == null ? "" : title.trim();
        if (cleanTitle.isBlank()) {
            // The check constraint refuses a titleless group; fail with a field error rather than a 500.
            throw NexoraException.validation("title", "REQUIRED", "Give the group a name.");
        }
        if (cleanTitle.length() > 120) {
            throw NexoraException.validation("title", "TOO_LONG",
                    "Group names can be up to 120 characters.");
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.CONVERSATION_CREATE, RateLimiter.userKey(creatorId));

        Set<UUID> requested = new LinkedHashSet<>(memberIds == null ? List.of() : memberIds);
        requested.remove(creatorId);
        if (requested.size() > MAX_GROUP_MEMBERS - 1) {
            throw NexoraException.validation("memberIds", "TOO_MANY",
                    "A group can have up to %d people.".formatted(MAX_GROUP_MEMBERS));
        }

        Addable addable = partitionAddable(actor, requested);
        if (addable.allowed().isEmpty()) {
            // A group of one is not a group. Refusing is better than creating an empty one the user then has to
            // work out how to populate.
            throw NexoraException.validation("memberIds", "REQUIRED",
                    "Add at least one person who can be messaged.");
        }

        Instant now = clock.instant();
        ConversationEntity conversation =
                ConversationEntity.group(Uuid7.generate(), cleanTitle, creatorId, now);
        conversations.save(conversation);

        participants.save(ParticipantEntity.admin(conversation.getId(), creatorId, now));
        for (UUID memberId : addable.allowed()) {
            participants.save(ParticipantEntity.member(conversation.getId(), memberId, now));
        }

        List<UUID> everyone = new ArrayList<>();
        everyone.add(creatorId);
        everyone.addAll(addable.allowed());

        events.publish(new MessagingEvents.ConversationCreated(
                Uuid7.generate(), conversation.getId(), conversation.getType().name(),
                creatorId, everyone, now));

        log.info("Group {} created by {} with {} member(s), {} omitted",
                conversation.getId(), creatorId, addable.allowed().size(), addable.omitted());

        return new GroupCreated(projectOne(actor, conversation), addable.omitted());
    }

    /** Adds people to an existing group. Admin only, same filtering rules as creation. */
    @Transactional
    public GroupCreated addMembers(NexoraPrincipal actor, UUID conversationId, List<UUID> memberIds) {
        ConversationMembership.Resolved resolved = membership.requireGroupAdminForUpdate(actor, conversationId);
        Instant now = clock.instant();

        Set<UUID> requested = new LinkedHashSet<>(memberIds == null ? List.of() : memberIds);
        requested.remove(actor.userId());
        if (requested.size() > MAX_GROUP_MEMBERS) {
            throw NexoraException.validation("memberIds", "TOO_MANY",
                    "A group can have up to %d people.".formatted(MAX_GROUP_MEMBERS));
        }
        var active = participants.findActiveMembers(conversationId);
        active.forEach(member -> requested.remove(member.getUserId()));
        Addable addable = partitionAddable(actor, requested);
        if (active.size() + addable.allowed().size() > MAX_GROUP_MEMBERS) {
            throw NexoraException.validation("memberIds", "TOO_MANY",
                    "A group can have up to %d people.".formatted(MAX_GROUP_MEMBERS));
        }

        int added = 0;
        for (UUID memberId : addable.allowed()) {
            Optional<ParticipantEntity> previous =
                    participants.findIncludingLeft(conversationId, memberId);
            if (previous.isPresent()) {
                ParticipantEntity row = previous.get();
                if (row.isActive()) {
                    // Already here. Not an error: re-adding somebody is a harmless client retry.
                    continue;
                }
                // rejoin() moves joinedAt forward, which is what stops a re-add from granting retrospective
                // access to the messages sent while they were out of the group.
                row.rejoin(now);
                participants.save(row);
            } else {
                participants.save(ParticipantEntity.member(conversationId, memberId, now));
            }
            added++;
        }

        if (added > 0) {
            appendGroupSystemMessage(resolved.conversation(), actor.userId(),
                    systemText(actor.userId(), added, "added"), now);
            evictUnread(conversationId, false);
        }

        log.info("{} member(s) added to group {} by {}, {} omitted",
                added, conversationId, actor.userId(), addable.omitted());
        return new GroupCreated(projectOne(actor, resolved.conversation()), addable.omitted());
    }

    /**
     * Removes a member. Admin only.
     *
     * <p>An admin cannot remove another admin. Without that rule, two admins can remove each other and whoever
     * taps first owns the group — and more importantly, a compromised admin account could evict everybody who
     * could undo it. Demotion is a separate, deliberate step.
     */
    @Transactional
    public void removeMember(NexoraPrincipal actor, UUID conversationId, UUID memberId) {
        ConversationMembership.Resolved resolved = membership.requireGroupAdminForUpdate(actor, conversationId);
        if (memberId.equals(actor.userId())) {
            // Leaving is the other endpoint. Removing yourself as an admin has different consequences for
            // succession, so it is not silently aliased.
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        ParticipantEntity target = participants.findActive(conversationId, memberId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (target.isAdmin()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }

        Instant now = clock.instant();
        target.leave(now);
        participants.save(target);
        appendGroupSystemMessage(resolved.conversation(), actor.userId(), systemText(memberId, 1, "removed"), now);
        // The removed member can no longer open this conversation, so their badge must stop counting it.
        evictUnread(conversationId, true, memberId);

        events.publish(new MessagingEvents.ParticipantLeft(
                Uuid7.generate(), conversationId, memberId, actor.userId(), now));
        log.info("Member {} removed from group {} by {}", memberId, conversationId, actor.userId());
    }

    /** Promotes a member to admin. Admin only. */
    @Transactional
    public void promote(NexoraPrincipal actor, UUID conversationId, UUID memberId) {
        membership.requireGroupAdminForUpdate(actor, conversationId);
        ParticipantEntity target = participants.findActive(conversationId, memberId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        target.promote();
        participants.save(target);
        log.info("Member {} promoted in group {} by {}", memberId, conversationId, actor.userId());
    }

    /** Renames a group. Admin only. */
    @Transactional
    public ConversationView rename(NexoraPrincipal actor, UUID conversationId, String title) {
        ConversationMembership.Resolved resolved = membership.requireGroupAdminForUpdate(actor, conversationId);
        String cleanTitle = title == null ? "" : title.trim();
        if (cleanTitle.isBlank() || cleanTitle.length() > 120) {
            throw NexoraException.validation("title", "INVALID",
                    "Group names are 1 to 120 characters.");
        }
        resolved.conversation().rename(cleanTitle);
        conversations.save(resolved.conversation());
        Instant now = clock.instant();
        appendGroupSystemMessage(resolved.conversation(), actor.userId(), "renamed the group", now);
        evictUnread(conversationId, false);
        return projectOne(actor, resolved.conversation());
    }

    /**
     * Leaves a conversation.
     *
     * <p>Permitted for a direct conversation too, where it means "hide this from my inbox". The row is retained
     * with {@code left_at} set rather than deleted, so the other side's history stays attributable and so a later
     * message can re-admit the leaver rather than finding no membership at all.
     *
     * <p>When the last admin of a group leaves, the longest-standing remaining member is promoted. A group with no
     * admin cannot add anybody, cannot be renamed, and cannot remove a bad actor — leaving it leaderless would be
     * the same as abandoning it.
     */
    @Transactional
    public void leave(NexoraPrincipal actor, UUID conversationId) {
        ConversationMembership.Resolved resolved =
                membership.requireWithConversationForUpdate(actor, conversationId);
        Instant now = clock.instant();

        ParticipantEntity self = resolved.participant();
        boolean wasAdmin = self.isAdmin();
        self.leave(now);
        participants.save(self);

        if (resolved.conversation().isGroup()) {
            appendGroupSystemMessage(resolved.conversation(), actor.userId(), "left the group", now);

            if (wasAdmin && participants.findAdmins(conversationId).isEmpty()) {
                participants.findActiveMembers(conversationId).stream()
                        .findFirst()
                        .ifPresent(successor -> {
                            successor.promote();
                            participants.save(successor);
                            log.info("Group {} had no admin after {} left; promoted {}",
                                    conversationId, actor.userId(), successor.getUserId());
                        });
            }
        }

        events.publish(new MessagingEvents.ParticipantLeft(
                Uuid7.generate(), conversationId, actor.userId(), actor.userId(), now));
        // The leaver's badge must stop counting it; a group's remaining members got a system message.
        evictUnread(conversationId, true, actor.userId());
        log.info("{} left conversation {}", actor.userId(), conversationId);
    }

    /** A system line is a real history entry, so maintain the same denormalized receipt as a normal send. */
    private void appendGroupSystemMessage(ConversationEntity conversation, UUID actorId, String text, Instant now) {
        UUID messageId = Uuid7.generate();
        messages.save(MessageEntity.system(messageId, conversation.getId(), actorId, text, now));
        conversation.recordMessage(messageId, now);
        conversations.save(conversation);
    }

    // ------------------------------------------------------------------ read

    /** The inbox, newest activity first. */
    @Transactional(readOnly = true)
    public List<ConversationView> inbox(NexoraPrincipal actor, Instant before, int limit) {
        int capped = Math.min(Math.max(limit, 1), Math.min(limits.pageSizeMax(), INBOX_PAGE_MAX));
        List<ParticipantEntity> memberships =
                participants.findInbox(actor.userId(), before, capped);
        return projector.projectInbox(actor, memberships);
    }

    private static final String INBOX_ENDPOINT = "messaging.inbox";

    /** Stable keyset over own viewer-visible activity, not a hidden global message timestamp. */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<ConversationView> inboxPage(NexoraPrincipal actor,
                                                                            String encodedCursor, int limit) {
        int capped = Math.min(Math.max(limit, 1), Math.min(limits.pageSizeMax(), INBOX_PAGE_MAX));
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash("visible-activity-v1");
        var after = cursors.decode(encodedCursor, actor.userId(), INBOX_ENDPOINT, filter);
        var fetched = after.isEmpty()
                ? participants.findVisibleInboxFirst(actor.userId(), capped + 1)
                : participants.findVisibleInboxAfter(actor.userId(),
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), capped + 1);
        boolean more = fetched.size() > capped;
        var rows = more ? fetched.subList(0, capped) : fetched;
        if (rows.isEmpty()) return com.nexora.platform.pagination.Page.empty();

        var items = projectInboxWindow(actor, rows);
        String next = null;
        if (more) {
            var last = rows.getLast();
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.getActivityAt().toString(),
                    last.getConversationId(), actor.userId(), INBOX_ENDPOINT, filter, clock.instant()));
        }
        return com.nexora.platform.pagination.Page.of(items, next);
    }

    private static final String CONVERSATION_SEARCH_ENDPOINT = "messaging.conversation-search";
    private static final int CONVERSATION_SEARCH_QUERY_MAX = 200;
    /** Bound expensive conversation projection independently of the number of matching results. */
    private static final int CONVERSATION_SEARCH_SCAN = 50;

    /**
     * Search current normal inbox conversations by their rendered title or participant name. Never search raw
     * account details or message content. Results have the same current membership and visible-tail validation
     * as the inbox. A short or empty page may have a continuation; null alone means the examined tail is exhausted.
     */
    // Current membership and request-tray authorization must be checked on the primary.
    @Transactional
    public com.nexora.platform.pagination.Page<ConversationView> searchInbox(NexoraPrincipal actor,
            String rawQuery, String encodedCursor, int limit) {
        String query = rawQuery == null ? "" : rawQuery.strip();
        if (query.isEmpty()) {
            throw NexoraException.validation("q", "REQUIRED", "Type something to search for.");
        }
        if (query.codePointCount(0, query.length()) > CONVERSATION_SEARCH_QUERY_MAX) {
            throw NexoraException.validation("q", "TOO_LONG",
                    "Searches can be up to %d characters.".formatted(CONVERSATION_SEARCH_QUERY_MAX));
        }
        query = query.toLowerCase(Locale.ROOT);
        rateLimiter.consumeOrThrow(RateLimitPolicy.MESSAGE_SEARCH, RateLimiter.userKey(actor.userId()));
        int capped = Math.min(Math.max(limit, 1), Math.min(limits.pageSizeMax(), INBOX_PAGE_MAX));
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash("visible-names-v1", query);
        var after = cursors.decode(encodedCursor, actor.userId(), CONVERSATION_SEARCH_ENDPOINT, filter);
        var fetched = after.isEmpty()
                ? participants.findVisibleSearchFirst(actor.userId(), CONVERSATION_SEARCH_SCAN + 1)
                : participants.findVisibleSearchAfter(actor.userId(),
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), CONVERSATION_SEARCH_SCAN + 1);
        boolean more = fetched.size() > CONVERSATION_SEARCH_SCAN;
        var rows = more ? fetched.subList(0, CONVERSATION_SEARCH_SCAN) : fetched;
        if (rows.isEmpty()) return com.nexora.platform.pagination.Page.empty();

        var visible = projectInboxWindow(actor, rows);
        List<ConversationView> matches = new ArrayList<>();
        int boundary = rows.size() - 1;
        int lastMatchIndex = -1;
        for (int i = 0; i < visible.size(); i++) {
            ConversationView item = visible.get(i);
            // The recipient may have moved a thread back to the request tray during projection.
            if (item.request() != null && item.request().incoming()
                    && !MessageRequestState.ACCEPTED.name().equals(item.request().state())) {
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
            if (matchesConversation(item, actor.userId(), query)) {
                if (matches.size() == capped) {
                    // Re-read from the last returned match next time, retaining the unreturned match.
                    more = true;
                    boundary = lastMatchIndex;
                    break;
                }
                matches.add(item);
                lastMatchIndex = i;
            }
        }
        // If an additional match did not fit, use the last returned match; otherwise advance over the whole
        // projected normal window, even when nothing matched. No withheld/request row anchors the cursor.
        String next = null;
        if (more) {
            var last = rows.get(boundary);
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.getActivityAt().toString(),
                    last.getConversationId(), actor.userId(), CONVERSATION_SEARCH_ENDPOINT, filter, clock.instant()));
        }
        return com.nexora.platform.pagination.Page.of(matches, next);
    }

    private static boolean matchesConversation(ConversationView item, UUID viewer, String query) {
        if (containsSearchText(item.title(), query)) return true;
        return item.participants().stream()
                .filter(p -> !p.left() && !viewer.equals(p.userId()))
                .anyMatch(p -> containsSearchText(p.displayName(), query)
                        || containsSearchText(p.handle(), query)
                        || p.handle() != null && containsSearchText("@" + p.handle(), query));
    }

    private static boolean containsSearchText(String value, String query) {
        return value != null && value.toLowerCase(Locale.ROOT).contains(query);
    }

    private List<ConversationView> projectInboxWindow(NexoraPrincipal actor,
            List<ParticipantRepository.InboxActivityRow> rows) {
        var ids = rows.stream().map(ParticipantRepository.InboxActivityRow::getConversationId).toList();
        var active = participants.findOwnActiveIn(actor.userId(), ids).stream().collect(
                java.util.stream.Collectors.toMap(ParticipantEntity::getConversationId, member -> member));
        List<ParticipantEntity> ordered = new ArrayList<>();
        var tails = new java.util.HashMap<UUID, UUID>();
        for (var row : rows) {
            ParticipantEntity self = active.get(row.getConversationId());
            if (self == null || !self.getJoinedAt().equals(row.getJoinedAt())) {
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
            ordered.add(self);
            tails.put(row.getConversationId(), row.getTailId());
        }
        var items = projector.projectVisibleInbox(actor, ordered, tails);
        if (items.size() != rows.size()) throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        for (int i = 0; i < rows.size(); i++) {
            var row = rows.get(i);
            var item = items.get(i);
            UUID projectedTail = item.lastMessage() == null ? null : item.lastMessage().id();
            Instant activity = item.lastMessageAt() == null ? item.createdAt() : item.lastMessageAt();
            // A concurrent hide or membership change is retryable; do not encode an unprojected tail.
            if (!item.id().equals(row.getConversationId())
                    || !java.util.Objects.equals(projectedTail, row.getTailId())
                    || !activity.equals(row.getActivityAt())) {
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
        }
        return items;
    }

    /** One conversation. */
    @Transactional(readOnly = true)
    public ConversationView get(NexoraPrincipal actor, UUID conversationId) {
        ConversationMembership.Resolved resolved =
                membership.requireWithConversation(actor, conversationId);
        return projector.project(actor, resolved.conversation(), resolved.participant());
    }

    /**
     * How many conversations have something unread.
     *
     * <p>Conversations, not messages. A badge showing 400 unread messages across three group chats tells somebody
     * nothing actionable; three tells them exactly what to do.
     */
    @Transactional(readOnly = true)
    public long unreadConversationCount(NexoraPrincipal actor) {
        UUID userId = actor.userId();
        return com.nexora.platform.cache.UnreadCounts.count(cache,
                com.nexora.platform.cache.UnreadCounts.CONVERSATIONS, userId,
                () -> participants.findConversationIdsWithUnread(userId, UNREAD_BADGE_SCAN).size());
    }

    /**
     * Evicts the badge of everyone still in the conversation plus {@code alsoEvict} (somebody who just left or was
     * removed). Loud when an account lost access — a count for a conversation they can no longer open must not
     * outlive the change — and quiet when the change only added a system message, which the TTL bounds.
     */
    private void evictUnread(UUID conversationId, boolean accessRemoved, UUID... alsoEvict) {
        if (cache == null) {
            return;
        }
        List<UUID> ids = new ArrayList<>();
        participants.findActiveMembers(conversationId).forEach(member -> ids.add(member.getUserId()));
        ids.addAll(java.util.Arrays.asList(alsoEvict));
        if (accessRemoved) {
            com.nexora.platform.cache.UnreadCounts.evict(cache,
                    com.nexora.platform.cache.UnreadCounts.CONVERSATIONS, ids);
        } else {
            com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                    com.nexora.platform.cache.UnreadCounts.CONVERSATIONS, ids);
        }
    }

    // ------------------------------------------------------------------ per-member settings

    /** Mutes a conversation until an instant, or unmutes when {@code until} is null. */
    @Transactional
    public ConversationView mute(NexoraPrincipal actor, UUID conversationId, Instant until) {
        ConversationMembership.Resolved resolved =
                membership.requireWithConversationForUpdate(actor, conversationId);
        resolved.participant().mute(until);
        participants.save(resolved.participant());
        return projector.project(actor, resolved.conversation(), resolved.participant());
    }

    @Transactional
    public ConversationView setNotificationLevel(NexoraPrincipal actor, UUID conversationId,
                                                 ParticipantEntity.NotificationLevel level) {
        ConversationMembership.Resolved resolved =
                membership.requireWithConversationForUpdate(actor, conversationId);
        resolved.participant().setNotificationLevel(level);
        participants.save(resolved.participant());
        return projector.project(actor, resolved.conversation(), resolved.participant());
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Splits requested members into those who may be added and a count of those who may not.
     *
     * <p>Batched: one relationship load and one settings load for the whole list, through the gate's batch-aware
     * {@code canInteract} path. Doing this per member would be the N+1 that makes creating a group with thirty
     * people slow, on the one action where the user is watching.
     */
    private Addable partitionAddable(NexoraPrincipal actor, Set<UUID> requested) {
        if (requested.isEmpty()) {
            return new Addable(List.of(), 0);
        }

        // Existence and visibility first, cheaply and in bulk. An id that does not resolve to a live account is
        // omitted for the same reason a filtered one is.
        Set<UUID> real = accounts.findAllById(requested).stream()
                .map(AccountDirectory.Account::userId)
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));

        Set<UUID> blocked = socialGraph.blockedAmong(actor.userId(), real);

        List<UUID> allowed = new ArrayList<>();
        for (UUID candidate : real) {
            if (blocked.contains(candidate)) {
                continue;
            }
            if (privacy.canInteract(actor, candidate, PrivacySetting.WHO_CAN_ADD_TO_GROUP,
                    ErrorCode.GROUP_ADD_NOT_PERMITTED).isDenied()) {
                continue;
            }
            allowed.add(candidate);
        }
        return new Addable(List.copyOf(allowed), requested.size() - allowed.size());
    }

    private ConversationView projectOne(NexoraPrincipal actor, ConversationEntity conversation) {
        ParticipantEntity self = participants
                .findActive(conversation.getId(), actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND));
        return projector.project(actor, conversation, self);
    }

    /**
     * System message text.
     *
     * <p>Deliberately does not name the accounts involved. The body is stored as written and is rendered to every
     * participant, including anybody added later — embedding a display name would freeze it at the time of writing
     * and would leak a name to somebody who joined afterwards. Clients resolve the actor from
     * {@code senderId} and render the phrase.
     */
    private static String systemText(UUID subject, int count, String verb) {
        return count == 1 ? verb + " a participant" : verb + " " + count + " participants";
    }

    /**
     * @param omitted how many requested members could not be added. A count, never a list: naming them would
     *                report a privacy setting back to the person it was set against
     */
    private record Addable(List<UUID> allowed, int omitted) {
    }

    /** @param omittedMembers see {@link Addable#omitted()} */
    public record GroupCreated(ConversationView conversation, int omittedMembers) {
    }

    /** Exposed for {@link MessageService}, which needs the request state to decide deliverability. */
    @Transactional(readOnly = true)
    public Optional<MessageRequestEntity> gatingRequest(UUID conversationId) {
        return requests.findAllForConversation(conversationId).stream()
                .filter(request -> request.getState() != MessageRequestState.ACCEPTED)
                .findFirst();
    }
}
