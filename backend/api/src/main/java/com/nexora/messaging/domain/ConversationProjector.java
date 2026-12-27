package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.HiddenMessageStore.MessageKey;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.api.ViewerReactions;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Turns entities into the views clients read.
 *
 * <p>Separated from the services because both {@link ConversationService} and {@link MessageService} render the
 * same two shapes, and because the batching rules are the whole difficulty. Every method here is written so that
 * rendering a page of N items costs a fixed number of queries rather than a number proportional to N — an inbox
 * that issues one query per conversation is the single most reliable way to make a messaging product feel slow.
 *
 * <h2>Read receipts are reciprocal, and that is enforced here</h2>
 * Turning your own read receipts off also hides everyone else's from you. Anything else is a one-way mirror: you
 * would see when others read your messages while they could not see when you read theirs, which is exactly the
 * asymmetry the setting exists to prevent. In a group a receipt shows only when <em>both</em> the reader and the
 * viewer have receipts enabled, so one member opting out removes only their own receipt rather than breaking the
 * feature for the group.
 */
@Component
public class ConversationProjector {

    /**
     * Bound on the hidden-message set loaded per history page.
     *
     * <p>High enough that reaching it means something else is wrong, and finite because an unbounded read on a
     * history page is worse than the visible bug of a hidden message reappearing.
     */
    private static final int HIDDEN_SCAN_LIMIT = 5_000;

    /** Participants rendered per conversation row. A large group's avatar strip needs a handful, not all 256. */
    private static final int PARTICIPANTS_RENDERED = 16;

    private final ConversationRepository conversations;
    private final ParticipantRepository participants;
    private final MessageRepository messages;
    private final MessageRequestRepository requests;
    private final HiddenMessageStore hidden;
    private final ReceiptStore receipts;
    private final AccountDirectory accounts;
    private final MediaAccess media;
    private final ViewerReactions reactions;
    private final PrivacyDecisionService privacy;
    private final Clock clock;

    /** Ordered attachments for a page of messages, one query per page. */
    private final com.nexora.messaging.infrastructure.MessageAttachmentStore attachments;

    /** Restrictions, for withholding a restrictor's read receipts from the account they restrict. */
    private final com.nexora.socialgraph.api.SocialGraph socialGraph;

    public ConversationProjector(ConversationRepository conversations,
                                 ParticipantRepository participants,
                                 MessageRepository messages,
                                 MessageRequestRepository requests,
                                 ReceiptStore receipts,
                                 AccountDirectory accounts,
                                 MediaAccess media,
                                 ViewerReactions reactions,
                                 PrivacyDecisionService privacy,
                                 com.nexora.messaging.infrastructure.MessageAttachmentStore attachments,
                                 com.nexora.socialgraph.api.SocialGraph socialGraph,
                                 HiddenMessageStore hidden) {
        this(conversations, participants, messages, requests, receipts, accounts, media, reactions,
                privacy, attachments, socialGraph, hidden, Clock.systemUTC());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ConversationProjector(ConversationRepository conversations, ParticipantRepository participants,
                                 MessageRepository messages, MessageRequestRepository requests,
                                 ReceiptStore receipts, AccountDirectory accounts, MediaAccess media,
                                 ViewerReactions reactions, PrivacyDecisionService privacy,
                                 com.nexora.messaging.infrastructure.MessageAttachmentStore attachments,
                                 com.nexora.socialgraph.api.SocialGraph socialGraph, HiddenMessageStore hidden,
                                 Clock clock) {
        this.clock = clock;
        this.socialGraph = socialGraph;
        this.attachments = attachments;
        this.conversations = conversations;
        this.participants = participants;
        this.messages = messages;
        this.requests = requests;
        this.hidden = hidden;
        this.receipts = receipts;
        this.accounts = accounts;
        this.media = media;
        this.reactions = reactions;
        this.privacy = privacy;
    }

    // ------------------------------------------------------------------ conversations

    /**
     * Renders one conversation.
     *
     * <p>Delegates to the batch path with a single-element list, so there is one implementation of the rendering
     * rules rather than two that can drift. The batch path's fixed query count is a small waste for one row and
     * the correctness is worth more.
     */
    public ConversationView project(NexoraPrincipal viewer, ConversationEntity conversation,
                                    ParticipantEntity self) {
        List<ConversationView> rendered = projectAll(viewer, List.of(conversation), List.of(self));
        return rendered.isEmpty() ? null : rendered.get(0);
    }

    /**
     * Renders the inbox from the caller's memberships.
     *
     * <p>Query budget, whatever the page size: one for the conversations, one for all participants across them, one
     * for account hydration, one for request rows, one per conversation for the unread count, and one for the last
     * messages. The unread count is the only per-row query and it is a capped index scan — see
     * {@link ConversationView#UNREAD_CAP}.
     */
    public List<ConversationView> projectInbox(NexoraPrincipal viewer,
                                               List<ParticipantEntity> memberships) {
        if (memberships.isEmpty()) {
            return List.of();
        }
        List<UUID> conversationIds = memberships.stream()
                .map(ParticipantEntity::getConversationId)
                .toList();

        Map<UUID, ConversationEntity> byId = new HashMap<>();
        for (ConversationEntity conversation : conversations.findAllByIdIn(conversationIds)) {
            byId.put(conversation.getId(), conversation);
        }

        List<ConversationEntity> ordered = new ArrayList<>();
        List<ParticipantEntity> selves = new ArrayList<>();
        for (ParticipantEntity membership : memberships) {
            ConversationEntity conversation = byId.get(membership.getConversationId());
            if (conversation == null) {
                // A participant row pointing at a missing conversation. A bug rather than a state; skip it so the
                // inbox renders instead of failing, and the absence is visible in the count.
                continue;
            }
            ordered.add(conversation);
            selves.add(membership);
        }
        return projectAll(viewer, ordered, selves);
    }

    /** Projection for the signed, reader-visible inbox, preserving the selected visible tail. */
    public List<ConversationView> projectVisibleInbox(NexoraPrincipal viewer, List<ParticipantEntity> memberships,
                                                      Map<UUID, UUID> visibleTails) {
        Map<UUID, ConversationEntity> byId = new HashMap<>();
        conversations.findAllByIdIn(memberships.stream().map(ParticipantEntity::getConversationId).toList())
                .forEach(c -> byId.put(c.getId(), c));
        List<ConversationEntity> ordered = new ArrayList<>();
        List<ParticipantEntity> selves = new ArrayList<>();
        for (ParticipantEntity member : memberships) {
            ConversationEntity c = byId.get(member.getConversationId());
            if (c != null) { ordered.add(c); selves.add(member); }
        }
        return projectAll(viewer, ordered, selves, visibleTails);
    }

    private List<ConversationView> projectAll(NexoraPrincipal viewer,
                                              List<ConversationEntity> conversationList,
                                              List<ParticipantEntity> selves) {
        return projectAll(viewer, conversationList, selves, null);
    }

    private List<ConversationView> projectAll(NexoraPrincipal viewer,
                                              List<ConversationEntity> conversationList,
                                              List<ParticipantEntity> selves,
                                              Map<UUID, UUID> visibleTails) {
        if (conversationList.isEmpty()) {
            return List.of();
        }
        List<UUID> conversationIds = conversationList.stream()
                .map(ConversationEntity::getId)
                .toList();

        // Every active participant across the page, in one query.
        Map<UUID, List<ParticipantEntity>> membersByConversation = new HashMap<>();
        Set<UUID> everyUserId = new LinkedHashSet<>();
        for (ParticipantEntity member : participants.findActiveMembersIn(conversationIds)) {
            membersByConversation
                    .computeIfAbsent(member.getConversationId(), key -> new ArrayList<>())
                    .add(member);
            everyUserId.add(member.getUserId());
        }

        Map<UUID, AccountDirectory.Account> accountsById = hydrate(everyUserId);

        // Request rows, so a pending first contact routes to the requests surface rather than the inbox.
        Map<UUID, MessageRequestEntity> requestByConversation = new HashMap<>();
        for (MessageRequestEntity request : requests.findAllForConversations(conversationIds)) {
            // The decision and the id of the action belong exclusively to the recipient. Publishing
            // PENDING or DECLINED to the requester would disclose a decision intended to be silent.
            if (request.getRecipientId().equals(viewer.userId())) {
                requestByConversation.put(request.getConversationId(), request);
            }
        }

        // The signed inbox selects a viewer-visible tail rather than the global last-message pointer.
        Map<UUID, MessageEntity> tails = new HashMap<>();
        for (ConversationEntity conversation : conversationList) {
            UUID tailId = visibleTails == null ? conversation.getLastMessageId() : visibleTails.get(conversation.getId());
            if (tailId == null) {
                continue;
            }
            messages.findInConversation(conversation.getId(), tailId)
                    .ifPresent(message -> tails.put(conversation.getId(), message));
        }

        Set<MessageKey> hiddenTails = hidden.hiddenAmong(viewer.userId(), tails.values().stream()
                .map(ConversationProjector::keyOf).toList());

        // Direct conversations whose counterpart is blocked either way render read-only. One query for the page.
        Map<UUID, UUID> counterpartByConversation = new HashMap<>();
        for (int i = 0; i < conversationList.size(); i++) {
            ConversationEntity conversation = conversationList.get(i);
            if (conversation.getType() != ConversationEntity.Type.DIRECT) {
                continue;
            }
            UUID selfId = selves.get(i).getUserId();
            membersByConversation.getOrDefault(conversation.getId(), List.of()).stream()
                    .map(ParticipantEntity::getUserId)
                    .filter(userId -> !userId.equals(selfId))
                    .findFirst()
                    .ifPresent(counterpart -> counterpartByConversation.put(conversation.getId(), counterpart));
        }
        Set<UUID> blockedCounterparts = counterpartByConversation.isEmpty()
                ? Set.of()
                : socialGraph.blockedAmong(viewer.userId(), Set.copyOf(counterpartByConversation.values()));

        // The group inbox is a preview, not an explicit reveal of blocked history. Ask one-way
        // block standing only for visible, non-tombstone group tails; direct and reverse reads stay unchanged.
        Set<UUID> groupTailSenders = new LinkedHashSet<>();
        for (int i = 0; i < conversationList.size(); i++) {
            ConversationEntity conversation = conversationList.get(i);
            MessageEntity tail = tails.get(conversation.getId());
            if (conversation.getType() == ConversationEntity.Type.GROUP && tail != null
                    && tail.isVisibleToMemberJoinedAt(selves.get(i).getJoinedAt())
                    && !hiddenTails.contains(keyOf(tail)) && !tail.isDeletedForEveryone()
                    && tail.getSenderId() != null && !viewer.userId().equals(tail.getSenderId())) {
                groupTailSenders.add(tail.getSenderId());
            }
        }
        Set<UUID> collapsedGroupTailSenders = groupTailSenders.isEmpty()
                ? Set.of() : socialGraph.blockedByAmong(viewer.userId(), groupTailSenders);

        Instant now = clock.instant();
        List<ConversationView> views = new ArrayList<>(conversationList.size());
        for (int i = 0; i < conversationList.size(); i++) {
            ConversationEntity conversation = conversationList.get(i);
            ParticipantEntity self = selves.get(i);

            List<ParticipantEntity> members =
                    membersByConversation.getOrDefault(conversation.getId(), List.of());
            if (visibleTails != null && members.stream().noneMatch(m -> m.getUserId().equals(viewer.userId())
                    && m.getJoinedAt().equals(self.getJoinedAt()))) {
                continue;
            }

            // The caller is part of their own current projection even in a large group. Preserve the
            // existing capped order when present; otherwise reserve the final slot for the caller from
            // these current active rows (never a stale initial membership or an additional foreign identity).
            List<ParticipantEntity> rendered = members.stream().limit(PARTICIPANTS_RENDERED).toList();
            if (rendered.stream().noneMatch(member -> member.getUserId().equals(viewer.userId()))) {
                var currentSelf = members.stream().filter(member -> member.getUserId().equals(viewer.userId()))
                        .findFirst();
                if (currentSelf.isPresent()) {
                    List<ParticipantEntity> withSelf = new ArrayList<>(rendered.stream()
                            .limit(PARTICIPANTS_RENDERED - 1).toList());
                    withSelf.add(currentSelf.get());
                    rendered = withSelf;
                }
            }
            List<ConversationView.Participant> renderedMembers = rendered.stream()
                    .map(member -> {
                        AccountDirectory.Account account = accountsById.get(member.getUserId());
                        return new ConversationView.Participant(
                                member.getUserId(),
                                account == null ? null : account.handle(),
                                account == null ? null : account.displayName(),
                                member.isAdmin(),
                                !member.isActive(),
                                member.getJoinedAt());
                    })
                    .toList();

            long unread = visibleTails == null ? unreadFor(conversation, self)
                    : visibleUnreadFor(conversation, self, tails.get(conversation.getId()));

            MessageEntity tail = tails.get(conversation.getId());
            MessageView lastMessage = tail == null
                    || !tail.isVisibleToMemberJoinedAt(self.getJoinedAt())
                    || hiddenTails.contains(keyOf(tail))
                    ? null
                    : projectMessagePreview(tail, accountsById,
                            conversation.getType() == ConversationEntity.Type.GROUP
                                    && tail.getSenderId() != null
                                    && collapsedGroupTailSenders.contains(tail.getSenderId()));

            MessageRequestEntity request = requestByConversation.get(conversation.getId());
            ConversationView.RequestState requestState = request == null
                    ? null
                    : new ConversationView.RequestState(
                            request.getId(),
                            request.getState().name(),
                            true);

            // A finite mute expires without a write; do not leave the client showing a muted badge.
            Instant mutedUntil = self.getMutedUntil();
            boolean muted = mutedUntil != null && mutedUntil.isAfter(now);
            views.add(new ConversationView(
                    conversation.getId(),
                    conversation.getType().name(),
                    conversation.getTitle(),
                    renderedMembers,
                    lastMessage,
                    Math.min(unread, ConversationView.UNREAD_CAP),
                    unread >= ConversationView.UNREAD_CAP,
                    muted,
                    muted ? mutedUntil : null,
                    self.getNotificationLevel().name(),
                    self.getRole().name(),
                    requestState,
                    visibleTails == null ? activityAt(conversation, self)
                            : lastMessage != null ? lastMessage.sentAt()
                            : self.getJoinedAt().isAfter(conversation.getCreatedAt()) ? self.getJoinedAt() : null,
                    conversation.getCreatedAt(),
                    // Immutable sets throw on contains(null), and a group has no counterpart.
                    counterpartByConversation.containsKey(conversation.getId())
                            && blockedCounterparts.contains(counterpartByConversation.get(conversation.getId()))));
        }
        return List.copyOf(views);
    }

    private static MessageKey keyOf(MessageEntity message) {
        return new MessageKey(message.getConversationId(), message.getId());
    }

    /**
     * The existing inbox timestamp cursor follows viewer-visible activity. A newcomer only sees
     * their own join time if all global activity preceded it; a new empty conversation keeps its
     * original null tail. The repository orders and pages on this same timestamp expression.
     */
    private static Instant activityAt(ConversationEntity conversation, ParticipantEntity self) {
        Instant last = conversation.getLastMessageAt();
        Instant activity = last == null ? conversation.getCreatedAt() : last;
        if (activity.isBefore(self.getJoinedAt())) {
            return self.getJoinedAt();
        }
        return last;
    }

    private long visibleUnreadFor(ConversationEntity conversation, ParticipantEntity self, MessageEntity tail) {
        if (tail == null || tail.getCreatedAt().isBefore(self.getJoinedAt())) return 0;
        if (self.getLastReadAt() == null) {
            return messages.countVisibleUnreadAllCapped(conversation.getId(), self.getUserId(),
                    self.getJoinedAt(), ConversationView.UNREAD_CAP + 1);
        }
        if (!tail.getCreatedAt().isAfter(self.getLastReadAt())) return 0;
        return messages.countVisibleUnreadCapped(conversation.getId(), self.getUserId(), self.getJoinedAt(),
                self.getLastReadAt(), ConversationView.UNREAD_CAP + 1);
    }

    private long unreadFor(ConversationEntity conversation, ParticipantEntity self) {
        Instant tail = conversation.getLastMessageAt();
        Instant joinedAt = self.getJoinedAt();
        if (tail == null || tail.isBefore(joinedAt)) {
            return 0;
        }
        if (self.getLastReadAt() == null) {
            return messages.countUnreadAllCapped(conversation.getId(), self.getUserId(),
                    joinedAt, ConversationView.UNREAD_CAP + 1);
        }
        if (!tail.isAfter(self.getLastReadAt())) {
            // Nothing newer than the read marker. Saves the count entirely for the common case of a conversation
            // the user is up to date with, which is most of the inbox most of the time.
            return 0;
        }
        return messages.countUnreadCapped(conversation.getId(), self.getUserId(),
                self.getLastReadAt(), joinedAt, ConversationView.UNREAD_CAP + 1);
    }

    /**
     * The inbox preview: no media, no reactions, no receipts.
     *
     * <p>Those cost queries and the preview shows one line of text. An unsent message still renders as a tombstone
     * here, which is why this goes through the same null-body handling as the history page rather than reading
     * {@code getBody()} directly.
     */
    private MessageView projectMessagePreview(MessageEntity message,
                                              Map<UUID, AccountDirectory.Account> accountsById) {
        // Nested thread previews keep their existing authorized history behavior.
        return projectMessagePreview(message, accountsById, false);
    }

    private MessageView projectMessagePreview(MessageEntity message,
                                              Map<UUID, AccountDirectory.Account> accountsById,
                                              boolean collapsedGroupTail) {
        if (message.isDeletedForEveryone()) {
            return MessageView.tombstone(message.getId(), message.getConversationId(),
                    message.getSenderId(), message.getCreatedAt());
        }
        AccountDirectory.Account sender = accountsById.get(message.getSenderId());
        return new MessageView(
                message.getId(),
                message.getConversationId(),
                message.getSenderId(),
                sender == null ? null : sender.handle(),
                sender == null ? null : sender.displayName(),
                message.getKind().name(),
                collapsedGroupTail ? null : message.getBody(),
                // This is a terminal one-line preview, not a history read. The reply target has
                // not been authorized for this viewer, so do not disclose its identifier.
                null,
                null,
                List.of(),
                message.getReactionCount(),
                null,
                List.of(),
                null,
                message.getEditedAt() != null,
                false,
                false,
                message.getCreatedAt(),
                List.of(),
                message.getForwardedFromMessageId() != null,
                message.getStoryId(),
                // A group preview must not reveal the body without the viewer opening the thread and revealing it.
                collapsedGroupTail);
    }

    // ------------------------------------------------------------------ messages

    /**
     * Renders a page of history.
     *
     * <p>Fixed query count: accounts, media, receipts, own reactions, and reply previews — five batched reads for
     * the page regardless of its size.
     *
     * @param hiddenIds messages the caller has hidden for themselves. Already removed from {@code page} by the
     *                  caller; passed so reply previews pointing at a hidden message render as absent
     */
    public List<MessageView> projectMessages(NexoraPrincipal viewer, UUID conversationId,
                                             List<MessageEntity> page, Set<UUID> hiddenIds) {
        if (page.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer.userId();
        // All current callers verify membership before loading a page. Rechecking it here is
        // the common last-mile gate for search, realtime, send/edit responses and nested previews.
        ParticipantEntity self = participants.findActive(conversationId, viewerId).orElse(null);
        if (self == null) {
            return List.of();
        }
        Instant joinedAt = self.getJoinedAt();
        List<MessageKey> candidateKeys = new ArrayList<>();
        for (MessageEntity message : page) {
            candidateKeys.add(keyOf(message));
            if (message.getReplyToMessageId() != null) {
                candidateKeys.add(new MessageKey(conversationId, message.getReplyToMessageId()));
            }
        }
        Set<MessageKey> exactHidden = hidden.hiddenAmong(viewerId, candidateKeys);
        page = page.stream()
                .filter(message -> conversationId.equals(message.getConversationId()))
                .filter(message -> message.isVisibleToMemberJoinedAt(joinedAt))
                .filter(message -> !hiddenIds.contains(message.getId()) && !exactHidden.contains(keyOf(message)))
                .toList();
        if (page.isEmpty()) {
            return List.of();
        }

        Set<UUID> senderIds = new LinkedHashSet<>();
        Set<UUID> messageIds = new LinkedHashSet<>();
        Set<UUID> mediaIds = new LinkedHashSet<>();
        Set<UUID> replyTargets = new LinkedHashSet<>();
        for (MessageEntity message : page) {
            senderIds.add(message.getSenderId());
            messageIds.add(message.getId());
            if (message.getMediaAssetId() != null) {
                mediaIds.add(message.getMediaAssetId());
            }
            if (message.getReplyToMessageId() != null) {
                replyTargets.add(message.getReplyToMessageId());
            }
        }

        // Reply previews, one query, scoped to this conversation so a crafted id cannot quote another thread.
        Map<UUID, MessageEntity> replyTargetsById = new HashMap<>();
        if (!replyTargets.isEmpty()) {
            for (MessageEntity target : messages.findAllInConversation(conversationId, replyTargets)) {
                if (!conversationId.equals(target.getConversationId())
                        || !target.isVisibleToMemberJoinedAt(joinedAt)
                        || hiddenIds.contains(target.getId()) || exactHidden.contains(keyOf(target))) {
                    continue;
                }
                replyTargetsById.put(target.getId(), target);
                senderIds.add(target.getSenderId());
                // Reply previews carry no media; do not issue an attachment URL for their target.
            }
        }

        // Every attachment on the page, in one query, added to the one media render below. Rows written before
        // multi-attachment existed have none and fall back to media_asset_id in toView.
        Map<UUID, List<UUID>> attachmentIds = attachments.byMessages(conversationId, messageIds);
        attachmentIds.values().forEach(mediaIds::addAll);

        Map<UUID, AccountDirectory.Account> accountsById = hydrate(senderIds);
        Map<UUID, MediaView> mediaById =
                mediaIds.isEmpty() ? Map.of() : media.renderAll(mediaIds);
        Map<UUID, String> ownReactions =
                reactions.ownReactionsAmong(viewerId, ReactionTarget.MESSAGE, messageIds);
        Map<UUID, Set<UUID>> readers = visibleReaders(viewerId, conversationId, messageIds);
        Set<UUID> collapsedSenders = collapsedSenders(viewerId, conversationId, senderIds);

        List<MessageView> views = new ArrayList<>(page.size());
        for (MessageEntity message : page) {
            MessageView replyPreview = null;
            UUID replyToId = message.getReplyToMessageId();
            if (replyToId != null) {
                MessageEntity target = replyTargetsById.get(replyToId);
                if (target != null) {
                    replyPreview = target.isDeletedForEveryone()
                            ? MessageView.tombstone(target.getId(), conversationId,
                                    target.getSenderId(), target.getCreatedAt())
                            : projectMessagePreview(target, accountsById);
                }
            }
            views.add(toView(message, accountsById, mediaById, ownReactions, readers, replyPreview,
                    viewerId, attachmentIds.get(message.getId()), collapsedSenders));
        }
        return List.copyOf(views);
    }

    /**
     * The senders on this page whose messages the viewer sees collapsed: accounts the viewer has blocked, in a
     * group conversation (PRIVACY_MODEL.md §4.1, group row).
     *
     * <p>Read-time, like every other block rule, so it holds from the moment the block commits and needs no
     * rewrite of history. One direction ({@link com.nexora.socialgraph.api.SocialGraph#blockedByAmong}): the blocked
     * account sees the blocker's messages normally. The conversation type is only read when somebody on the page is
     * actually blocked, so an ordinary page costs one extra indexed query and no more. A direct conversation is
     * never collapsed — it is rendered read-only instead ({@code ConversationView}'s last flag), and its history
     * stays readable.
     */
    Set<UUID> collapsedSenders(UUID viewerId, UUID conversationId, Set<UUID> senderIds) {
        if (viewerId == null) {
            return Set.of();
        }
        Set<UUID> others = new LinkedHashSet<>(senderIds);
        others.remove(viewerId);
        if (others.isEmpty()) {
            return Set.of();
        }
        Set<UUID> blocked = socialGraph.blockedByAmong(viewerId, others);
        if (blocked == null || blocked.isEmpty()) {
            return Set.of();
        }
        boolean group = conversations.findById(conversationId)
                .map(conversation -> conversation.getType() != ConversationEntity.Type.DIRECT)
                .orElse(false);
        return group ? Set.copyOf(blocked) : Set.of();
    }

    private MessageView toView(MessageEntity message,
                               Map<UUID, AccountDirectory.Account> accountsById,
                               Map<UUID, MediaView> mediaById,
                               Map<UUID, String> ownReactions,
                               Map<UUID, Set<UUID>> readers,
                               MessageView replyPreview,
                               UUID viewerId,
                               List<UUID> attachmentAssetIds,
                               Set<UUID> collapsedSenders) {
        if (message.isDeletedForEveryone()) {
            return MessageView.tombstone(message.getId(), message.getConversationId(),
                    message.getSenderId(), message.getCreatedAt());
        }

        AccountDirectory.Account sender = accountsById.get(message.getSenderId());
        List<MediaView> attachments = new ArrayList<>(1);
        if (message.getMediaAssetId() != null) {
            MediaView view = mediaById.get(message.getMediaAssetId());
            if (view != null) {
                // A missing key means the asset was deleted between the message being read and this call, which is
                // normal and must render as an absent attachment rather than an error.
                attachments.add(view);
            }
        }

        return new MessageView(
                message.getId(),
                message.getConversationId(),
                message.getSenderId(),
                sender == null ? null : sender.handle(),
                sender == null ? null : sender.displayName(),
                message.getKind().name(),
                message.getBody(),
                replyPreview == null ? null : message.getReplyToMessageId(),
                replyPreview,
                List.copyOf(attachments),
                message.getReactionCount(),
                ownReactions.get(message.getId()),
                List.copyOf(readers.getOrDefault(message.getId(), Set.of())),
                // The client id is echoed only to its own sender: it is that client's correlation token and means
                // nothing to anybody else.
                message.getSenderId().equals(viewerId) ? message.getClientId() : null,
                message.getEditedAt() != null,
                false,
                false,
                message.getCreatedAt(),
                allAttachments(message, attachmentAssetIds, mediaById),
                message.getForwardedFromMessageId() != null,
                message.getStoryId(),
                collapsedSenders.contains(message.getSenderId()));
    }

    /**
     * Every attachment in order: the attachment rows when there are any, else the legacy single asset. A missing
     * render (the asset was deleted) is skipped rather than failing the message, like the legacy field.
     */
    private static List<MediaView> allAttachments(MessageEntity message, List<UUID> attachmentAssetIds,
                                                  Map<UUID, MediaView> mediaById) {
        List<UUID> ids = attachmentAssetIds != null && !attachmentAssetIds.isEmpty()
                ? attachmentAssetIds
                : message.getMediaAssetId() == null ? List.of() : List.of(message.getMediaAssetId());
        List<MediaView> views = new ArrayList<>(ids.size());
        for (UUID id : ids) {
            MediaView view = mediaById.get(id);
            if (view != null) {
                views.add(view);
            }
        }
        return List.copyOf(views);
    }

    /**
     * Read receipts the viewer is entitled to see.
     *
     * <p>Reciprocal in both directions: empty when the viewer has their own receipts off, and filtered to readers
     * who have theirs on. Two settings loads for the page — the viewer's and every reader's — rather than one per
     * message.
     */
    Map<UUID, Set<UUID>> visibleReaders(UUID viewerId, UUID conversationId,
                                                Collection<UUID> messageIds) {
        PrivacySettings viewerSettings = privacy.settingsOf(viewerId);
        if (!viewerSettings.flag(PrivacySetting.READ_RECEIPTS)) {
            // The reciprocal half. Somebody who has turned receipts off does not get to watch others'.
            return Map.of();
        }

        Map<UUID, Set<UUID>> raw = receipts.readersOf(conversationId, messageIds);
        if (raw.isEmpty()) {
            return Map.of();
        }

        Set<UUID> readerIds = new LinkedHashSet<>();
        raw.values().forEach(readerIds::addAll);
        Map<UUID, PrivacySettings> readerSettings = privacy.settingsOf(readerIds);

        Set<UUID> sharing = new LinkedHashSet<>();
        for (UUID readerId : readerIds) {
            PrivacySettings settings = readerSettings.get(readerId);
            // Absent settings fail closed: an unresolvable account's receipt is not shown.
            if (settings != null && settings.flag(PrivacySetting.READ_RECEIPTS)) {
                sharing.add(readerId);
            }
        }
        // Read state is private across a current block in either direction, even in a group whose message history
        // remains readable. Unlike collapsed group message bodies, the block rule for receipts is symmetric.
        if (!sharing.isEmpty()) {
            Set<UUID> blocked = socialGraph.blockedAmong(viewerId, sharing);
            if (blocked == null) return Map.of();
            sharing.removeAll(blocked);
        }
        // A reader who restricts the viewer does not show the viewer that they have read.
        if (!sharing.isEmpty()) {
            sharing.removeAll(socialGraph.restrictingAmong(viewerId, sharing));
        }

        Map<UUID, Set<UUID>> filtered = new HashMap<>();
        raw.forEach((messageId, allReaders) -> {
            Set<UUID> visible = new LinkedHashSet<>(allReaders);
            visible.retainAll(sharing);
            if (!visible.isEmpty()) {
                filtered.put(messageId, visible);
            }
        });
        return filtered;
    }

    private Map<UUID, AccountDirectory.Account> hydrate(Collection<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, AccountDirectory.Account> byId = new HashMap<>();
        for (AccountDirectory.Account account : accounts.findAllById(userIds)) {
            byId.put(account.userId(), account);
        }
        return byId;
    }

    static int hiddenScanLimit() {
        return HIDDEN_SCAN_LIMIT;
    }
}
