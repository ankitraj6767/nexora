package com.nexora.realtime;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.messaging.domain.ConversationMembership;
import com.nexora.messaging.domain.PresenceService;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;

/**
 * Decides whether a session may subscribe to a channel.
 *
 * <p>This is the control the roadmap's realtime exit criteria single out: "a non-member cannot subscribe to a
 * conversation channel" ({@code docs/ROADMAP.md}). Everything else about the gateway is plumbing; this is the
 * part where getting it wrong means one account reads another's messages in real time, silently, with no
 * request in any access log because a subscription is not a request.
 *
 * <h2>It delegates rather than deciding</h2>
 * Every answer comes from the module that owns the question — {@link ConversationMembership} for
 * conversations, {@link PresenceService} for presence, {@link CommunityAccess} for communities.
 * Reimplementing a membership check here would create a
 * second gate that can disagree with the first, and the whole reason {@code ConversationMembership} exists as a
 * component is that the same check in five places became five checks in five states.
 *
 * <h2>Authorisation happens once per subscription, and that is not sufficient on its own</h2>
 * A subscription outlives the check that permitted it: somebody removed from a group an hour after
 * subscribing would keep receiving its messages if this were the only gate. Two things close that. The
 * periodic token re-check drops a socket whose session died. And, more importantly, delivery re-reads the
 * message through {@code MessageService.one}, which applies the membership gate again at the moment of
 * sending — so a stale subscription delivers nothing. This guard bounds who may attach; the read path is what
 * keeps it honest over time.
 */
@Component
public class ChannelSubscriptionGuard {

    private static final Logger log = LoggerFactory.getLogger(ChannelSubscriptionGuard.class);

    private final ConversationMembership membership;
    private final PresenceService presence;
    private final CommunityAccess communities;

    public ChannelSubscriptionGuard(ConversationMembership membership, PresenceService presence,
                                    CommunityAccess communities) {
        this.membership = membership;
        this.presence = presence;
        this.communities = communities;
    }

    /**
     * @return true when the subscription is permitted
     */
    public boolean permits(NexoraPrincipal actor, RealtimeChannel channel) {
        if (actor == null || actor.isAnonymous()) {
            return false;
        }

        return switch (channel.kind()) {
            case CONVERSATION -> permitsConversation(actor, channel);
            case USER -> permitsUser(actor, channel);
            case PRESENCE -> permitsPresence(actor, channel);
            case COMMUNITY -> permitsCommunity(actor, channel);
        };
    }

    /**
     * Conversation membership, via the one gate.
     *
     * <p>{@code find} rather than {@code require}: absence is a value here, not an exception. The gate throws
     * {@code CONVERSATION_NOT_FOUND} for a non-member because a REST caller must not learn whether the
     * conversation exists, and that reasoning is preserved rather than lost — a refused subscription closes with
     * {@code 4403} and no detail, which tells a prober exactly as much as a refusal for a conversation that
     * does not exist at all.
     */
    private boolean permitsConversation(NexoraPrincipal actor, RealtimeChannel channel) {
        try {
            return membership.find(actor, channel.id()).isPresent();
        } catch (RuntimeException e) {
            // Fail closed. A database failure must not open a channel; the client's reconnect will retry.
            log.warn("Conversation subscription check failed for {}: {}", channel, e.toString());
            return false;
        }
    }

    /**
     * Own notifications only.
     *
     * <p>A plain identity comparison, and deliberately not "may this account read that account's profile" or
     * anything else that could be relaxed later. The {@code user:} channel carries notification badges, which
     * are a live index of who is interacting with somebody — the sort of thing that is not obviously sensitive
     * until it is used to work out who somebody is talking to.
     */
    private boolean permitsUser(NexoraPrincipal actor, RealtimeChannel channel) {
        return actor.userId().equals(channel.id());
    }

    /**
     * Presence, gated by the subject's own settings.
     *
     * <p>{@code PresenceService.presenceOf} returns a {@code visible} flag saying whether the subject shares
     * presence with this viewer at all, and that flag is the authorisation. A viewer who may not see somebody's
     * presence must not be able to subscribe: the channel would deliver every transition, which reveals the
     * pattern even if each individual frame were filtered.
     *
     * <p>Subscribing to one's own presence is permitted and needs no check — {@code presenceOf} removes the
     * caller from its own query, so it would otherwise refuse.
     */
    private boolean permitsPresence(NexoraPrincipal actor, RealtimeChannel channel) {
        if (actor.userId().equals(channel.id())) {
            return true;
        }
        try {
            Map<java.util.UUID, PresenceService.Presence> answer =
                    presence.presenceOf(actor, List.of(channel.id()));
            PresenceService.Presence subject = answer.get(channel.id());
            return subject != null && subject.visible();
        } catch (RuntimeException e) {
            log.warn("Presence subscription check failed for {}: {}", channel, e.toString());
            return false;
        }
    }

    /**
     * Community membership, via {@link CommunityAccess}.
     *
     * <p>The grant is active membership ({@code IsCommunityMember}), not "may this viewer read the
     * community over HTTP". A {@code PUBLIC} community is world-readable and is not a world-subscribable
     * broadcast: attaching to {@code community:{id}} is closer to joining the room than to reading a
     * public page. Banned accounts are refused by the same port. A missing community, a non-member and
     * a banned member all return {@code false}, and the gateway closes {@code 4403} with no detail.
     *
     * <p>Blocking between two members does not revoke either membership, so it is not a subscribe-time
     * check here. Delivery of community activity, once it is published, re-reads through the same
     * content gates the REST path uses.
     */
    private boolean permitsCommunity(NexoraPrincipal actor, RealtimeChannel channel) {
        try {
            return communities.canSubscribeRealtime(channel.id(), actor.userId());
        } catch (RuntimeException e) {
            log.warn("Community subscription check failed for {}: {}", channel, e.toString());
            return false;
        }
    }
}
