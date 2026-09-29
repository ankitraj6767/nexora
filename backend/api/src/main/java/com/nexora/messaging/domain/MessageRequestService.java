package com.nexora.messaging.domain;

import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The message request queue: first contact from somebody outside your circle.
 *
 * <h2>Accepting is loud, declining is silent</h2>
 * Acceptance raises {@link MessagingEvents.MessageRequestAccepted}, which notifies the requester that their
 * messages went through — one notification for the whole backlog, not one per message. Declining raises nothing and
 * is indistinguishable, from the requester's side, from a message that was delivered and ignored.
 *
 * <p>That asymmetry is the entire control. Telling somebody they were declined turns a decline into a signal to
 * retry from a new account, and the population that would act on that signal is exactly the population the queue
 * exists to filter. The cost is that a well-meaning person never learns why they got no reply, which is a real cost
 * and a smaller one.
 *
 * <h2>A decline is permanent</h2>
 * There is no transition back to pending, and {@link ConversationService#openDirect} refuses a pair with a declined
 * request. Without both halves the decline would be defeated by tapping "Message" again.
 */
@Service
public class MessageRequestService {

    private static final Logger log = LoggerFactory.getLogger(MessageRequestService.class);

    private static final int PAGE = 50;

    private final MessageRequestRepository requests;
    private final ConversationRepository conversations;
    private final ParticipantRepository participants;
    private final MessageRepository messages;
    private final ConversationProjector projector;
    private final DomainEventPublisher events;
    private final Clock clock;
    /** The global unread badge cache; null means uncached. */
    private final com.nexora.platform.cache.CachePort cache;

    public MessageRequestService(MessageRequestRepository requests,
                                 ConversationRepository conversations,
                                 ParticipantRepository participants,
                                 MessageRepository messages,
                                 ConversationProjector projector,
                                 DomainEventPublisher events,
                                 Clock clock) {
        this(requests, conversations, participants, messages, projector, events, clock, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public MessageRequestService(MessageRequestRepository requests,
                                 ConversationRepository conversations,
                                 ParticipantRepository participants,
                                 MessageRepository messages,
                                 ConversationProjector projector,
                                 DomainEventPublisher events,
                                 Clock clock,
                                 com.nexora.platform.cache.CachePort cache) {
        this.cache = cache;
        this.requests = requests;
        this.conversations = conversations;
        this.participants = participants;
        this.messages = messages;
        this.projector = projector;
        this.events = events;
        this.clock = clock;
    }

    /**
     * The caller's pending incoming requests.
     *
     * <p>A separate surface from the inbox, deliberately. Mixing them would put unsolicited contact in front of
     * somebody alongside their actual conversations, which is what the queue exists to avoid.
     */
    @Transactional(readOnly = true)
    public List<ConversationView> pending(NexoraPrincipal actor) {
        List<MessageRequestEntity> pending =
                requests.findPendingFor(actor.userId(), Limit.of(PAGE));
        if (pending.isEmpty()) {
            return List.of();
        }

        List<ParticipantEntity> memberships = new ArrayList<>(pending.size());
        for (MessageRequestEntity request : pending) {
            participants.findActive(request.getConversationId(), actor.userId())
                    .ifPresent(memberships::add);
        }
        return projector.projectInbox(actor, memberships);
    }

    @Transactional(readOnly = true)
    public long pendingCount(NexoraPrincipal actor) {
        return requests.countPendingFor(actor.userId());
    }

    /**
     * Accepts a request, releasing the backlog.
     *
     * @throws NexoraException {@code NOT_FOUND} when the request does not exist or is not the caller's to decide.
     *         Never {@code FORBIDDEN}: a request id somebody else holds must not be confirmable by guessing
     */
    @Transactional
    public ConversationView accept(NexoraPrincipal actor, UUID requestId) {
        MessageRequestEntity request = ownedRequest(actor, requestId);
        Instant now = clock.instant();

        if (!request.accept(now)) {
            // Already decided. Idempotent for an accept that already happened; a declined request cannot be
            // accepted, and returning the conversation rather than an error keeps a double tap harmless.
            log.debug("Request {} was already {}", requestId, request.getState());
            return projectConversation(actor, request.getConversationId());
        }
        requests.save(request);

        int backlog = messages.countLive(request.getConversationId());
        events.publish(new MessagingEvents.MessageRequestAccepted(
                Uuid7.generate(), request.getId(), request.getConversationId(),
                request.getRequesterId(), request.getRecipientId(), backlog, now));

        log.info("Message request {} accepted by {}: {} backlogged message(s) released",
                requestId, actor.userId(), backlog);
        return projectConversation(actor, request.getConversationId());
    }

    /**
     * Declines a request, silently and permanently.
     *
     * <p>Raises no event and sends no notification. The caller also leaves the conversation, so it disappears from
     * their requests surface — the messages stay in the database, attached to a conversation nobody will open,
     * because deleting somebody else's sent messages is not this action's business and the moderation path may
     * still need them if the requester is reported.
     */
    @Transactional
    public void decline(NexoraPrincipal actor, UUID requestId) {
        MessageRequestEntity request = ownedRequest(actor, requestId);
        Instant now = clock.instant();

        if (!request.decline(now)) {
            log.debug("Request {} was already {}", requestId, request.getState());
            return;
        }
        requests.save(request);

        participants.findActive(request.getConversationId(), actor.userId())
                .ifPresent(self -> {
                    self.leave(now);
                    participants.save(self);
                });
        // The decliner left the conversation, so their badge must stop counting it. Loud, as for any lost access.
        com.nexora.platform.cache.UnreadCounts.evict(cache, com.nexora.platform.cache.UnreadCounts.CONVERSATIONS,
                java.util.List.of(actor.userId()));

        // Deliberately no event and no notification. See the class comment.
        log.info("Message request {} declined by {}", requestId, actor.userId());
    }

    private MessageRequestEntity ownedRequest(NexoraPrincipal actor, UUID requestId) {
        MessageRequestEntity request = requests.findById(requestId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!request.getRecipientId().equals(actor.userId())) {
            // 404, not 403: the requester must not be able to confirm a request exists by probing ids, and nor must
            // anybody else.
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        return request;
    }

    private ConversationView projectConversation(NexoraPrincipal actor, UUID conversationId) {
        ConversationEntity conversation = conversations.findById(conversationId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND));
        ParticipantEntity self = participants.findActive(conversationId, actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND));
        return projector.project(actor, conversation, self);
    }
}
