package com.nexora.platform.event;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.web.RequestContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Clock;
import java.util.Collection;
import java.util.UUID;

/**
 * Appends domain events to the transactional outbox.
 *
 * <p>The only sanctioned way to publish. There is no direct-to-broker path, and there is no
 * "publish after commit" convenience method — both reintroduce the lost-event gap that the outbox
 * exists to close.
 *
 * <h2>Usage</h2>
 * <pre>{@code
 * @Transactional
 * public PostView create(Principal author, CreatePostCommand command) {
 *     PostEntity post = repository.save(PostEntity.from(author, command));
 *     events.publish(new PostCreated(post.id(), author.userId(), post.audience(), ...));
 *     return projection.of(post, author);
 * }   // one commit: the post and the intent to publish are atomic
 * }</pre>
 *
 * <p>Publishing outside a transaction is a programming error and throws, rather than silently writing
 * an event for state that may not exist.
 */
@Component
public class DomainEventPublisher {

    private static final Logger log = LoggerFactory.getLogger(DomainEventPublisher.class);

    private final OutboxEventRepository outbox;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public DomainEventPublisher(OutboxEventRepository outbox, ObjectMapper objectMapper, Clock clock) {
        this.outbox = outbox;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    /**
     * Appends an event. Must be called inside an active transaction.
     *
     * @throws IllegalStateException when no transaction is active — a loud failure at development time
     *                               instead of a silent inconsistency in production
     */
    public void publish(DomainEvent event) {
        requireTransaction(event);

        String payload = serialise(event);
        UUID eventId = event.eventId() != null ? event.eventId() : Uuid7.generate();

        OutboxEvent row = new OutboxEvent(
                eventId,
                event.aggregateType(),
                event.aggregateId(),
                event.eventType(),
                event.schemaVersion(),
                payload,
                event.actorId(),
                // Fall back to the ambient request id so an event raised deep in a service still
                // carries the correlation without every call site remembering to pass it.
                event.correlationId() != null ? event.correlationId() : currentCorrelationId(),
                event.occurredAt() != null ? event.occurredAt() : clock.instant());

        outbox.save(row);

        log.debug("Appended {} to the outbox (eventId={}, aggregate={}/{})",
                event.eventType(), eventId, event.aggregateType(), event.aggregateId());
    }

    public void publishAll(Collection<? extends DomainEvent> events) {
        events.forEach(this::publish);
    }

    private void requireTransaction(DomainEvent event) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException(
                    ("Refusing to publish %s outside a transaction. The outbox is only correct when the "
                            + "event and the state change commit together. Wrap the caller in "
                            + "@Transactional.").formatted(event.eventType()));
        }
    }

    private String serialise(DomainEvent event) {
        try {
            return objectMapper.writeValueAsString(event);
        } catch (JsonProcessingException e) {
            // Fail the transaction. Silently dropping an event would leave downstream state
            // permanently wrong with no trace of why.
            throw new IllegalStateException(
                    "Failed to serialise event " + event.eventType(), e);
        }
    }

    private static String currentCorrelationId() {
        String requestId = RequestContext.requestId();
        return "-".equals(requestId) ? null : requestId;
    }
}
