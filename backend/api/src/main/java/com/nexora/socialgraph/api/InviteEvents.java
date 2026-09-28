package com.nexora.socialgraph.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/** Invite-link events. Ids only; never the token. */
public final class InviteEvents {

    private InviteEvents() {
    }

    /**
     * Somebody who registered through an invite link verified their account.
     *
     * <p>The inviter is told ({@code INVITE_ACCEPTED}). The follow the redemption created is published separately as
     * {@link GraphEvents.FollowCreated}, so every consumer of follows sees it the ordinary way.
     *
     * @param followState {@code ACTIVE}, {@code PENDING} (the inviter approves followers) or {@code SKIPPED}
     */
    public record InviteAccepted(
            UUID eventId,
            UUID inviteId,
            UUID inviterId,
            UUID inviteeId,
            String followState,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.InviteAccepted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return inviteId;
        }

        @Override
        public String aggregateType() {
            return "invite";
        }

        @Override
        public UUID actorId() {
            return inviteeId;
        }
    }
}
