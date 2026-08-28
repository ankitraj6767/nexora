package com.nexora.messaging.domain;

import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Lets {@code reactions} resolve a message.
 *
 * <p>Registering this bean is what turns {@code PUT /api/v1/reactions/MESSAGE/{id}} from a {@code 501} into a
 * working endpoint: {@code ReactionService} indexes resolvers by target type at construction and throws
 * {@code NOT_IMPLEMENTED} when the map misses. No change to {@code reactions} was needed, which is the point of the
 * inverted dependency.
 *
 * <h2>Resolution costs sixteen index probes, and that is accepted here</h2>
 * The reactions API is keyed by target id alone — {@code /reactions/{targetType}/{targetId}} — so there is no
 * conversation in the request to prune on, and {@code messaging_message} is partitioned by {@code conversation_id}.
 * Adding a conversation id to the reactions route would have made the URL shape differ per target type, which is
 * exactly the uniformity the single reactions table exists to preserve. Sixteen probes on a primary-key index for a
 * deliberate user action is a fair trade; it would not be on a list surface, which is why history rendering reads
 * reaction counts off the message row instead.
 *
 * <h2>Membership is the gate, and it is not optional</h2>
 * Without it, reacting would be a probe: react to a guessed message id and a {@code 200} says the message exists.
 * Worse, it would put a notification in front of somebody from an account that cannot otherwise reach them at all.
 */
@Component
public class MessageReactableTarget implements ReactableTarget {

    private final MessageRepository messages;
    private final ParticipantRepository participants;

    public MessageReactableTarget(MessageRepository messages, ParticipantRepository participants) {
        this.messages = messages;
        this.participants = participants;
    }

    @Override
    public ReactionTarget targetType() {
        return ReactionTarget.MESSAGE;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Resolved> resolveForActor(NexoraPrincipal actor, UUID targetId) {
        if (actor == null || actor.isAnonymous()) {
            return Optional.empty();
        }
        return messages.findByIdAcrossPartitions(targetId)
                // An unsent message cannot be reacted to. Its body is gone and a reaction on a tombstone is
                // meaningless — and it would notify the sender about content they withdrew.
                .filter(message -> !message.isDeletedForEveryone())
                .filter(message -> !message.isSystem())
                .filter(message -> participants
                        .findActive(message.getConversationId(), actor.userId())
                        // Messages predating the reactor's membership are not theirs to react to, for the same
                        // reason they are not theirs to read.
                        .filter(self -> message.isVisibleToMemberJoinedAt(self.getJoinedAt()))
                        .isPresent())
                .map(message -> new Resolved(message.getId(), message.getSenderId()));
    }

    @Override
    @Transactional
    public void adjustCounter(UUID targetId, int delta) {
        // The update needs the partition key, which the interface does not carry — so the conversation is resolved
        // first. Two statements rather than one, and unavoidable without changing the port's signature for every
        // other target type. Both are primary-key operations.
        messages.findByIdAcrossPartitions(targetId).ifPresent(message ->
                // A targeted increment, not load-mutate-save: two concurrent reactions must not both read the same
                // count and both write count+1.
                messages.adjustReactionCount(message.getConversationId(), targetId, delta));
    }
}
