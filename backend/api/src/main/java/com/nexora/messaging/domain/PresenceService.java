package com.nexora.messaging.domain;

import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.PresenceStore;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.Relationship;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Typing indicators and presence, gated.
 *
 * <p>{@link PresenceStore} answers "is this account online". This class answers "may this viewer know", which is a
 * different and much more consequential question. Presence is among the most effective stalking signals a social
 * product can leak — it reveals when somebody is awake, when they are at their desk, and when their routine changes
 * — which is why {@code SHOW_LAST_ACTIVE} defaults to {@link PrivacyLevel#NO_ONE} and {@code SHOW_ONLINE_STATUS} to
 * friends only.
 *
 * <h2>Typing is reciprocal, like read receipts</h2>
 * Somebody who has turned {@code TYPING_INDICATORS} off does not see others' either. The same one-way-mirror
 * argument applies: without reciprocity you could watch people compose replies while they could not watch you.
 *
 * <h2>Sharing a conversation is not consent to presence</h2>
 * Membership gets you the conversation; the account-level setting still decides presence. A group chat with a
 * stranger in it must not become a way to watch when that stranger is online.
 */
@Service
public class PresenceService {

    private final PresenceStore store;
    private final ParticipantRepository participants;
    private final ConversationMembership membership;
    private final PrivacyDecisionService privacy;

    public PresenceService(PresenceStore store,
                           ParticipantRepository participants,
                           ConversationMembership membership,
                           PrivacyDecisionService privacy) {
        this.store = store;
        this.participants = participants;
        this.membership = membership;
        this.privacy = privacy;
    }

    // ------------------------------------------------------------------ typing

    /**
     * Signals that the caller is typing.
     *
     * <p>Gated on the caller's <em>own</em> {@code TYPING_INDICATORS}: somebody who has the setting off does not
     * emit a signal at all, rather than emitting one that readers filter. Filtering at read time would leave the
     * signal in Redis where a future reader could forget to filter it.
     */
    /**
     * @return whether a signal was actually written. False means the caller has
     *         {@code TYPING_INDICATORS} off, so there is nothing for anybody to see — which the realtime
     *         gateway needs to know, because announcing a typing frame for a signal that was suppressed
     *         would defeat the setting while the Redis key correctly stayed absent. A caller that does
     *         not care may ignore it; the REST endpoint does
     */
    @Transactional(readOnly = true)
    public boolean startTyping(NexoraPrincipal actor, UUID conversationId) {
        membership.require(actor, conversationId);
        if (!privacy.settingsOf(actor.userId()).flag(PrivacySetting.TYPING_INDICATORS)) {
            return false;
        }
        store.startTyping(conversationId, actor.userId());
        return true;
    }

    @Transactional(readOnly = true)
    public void stopTyping(NexoraPrincipal actor, UUID conversationId) {
        membership.require(actor, conversationId);
        store.stopTyping(conversationId, actor.userId());
    }

    /**
     * Who is typing in a conversation, from the caller's point of view.
     *
     * <p>Empty when the caller has their own indicator off — the reciprocal half.
     */
    @Transactional(readOnly = true)
    public Set<UUID> typing(NexoraPrincipal actor, UUID conversationId) {
        membership.require(actor, conversationId);
        if (!privacy.settingsOf(actor.userId()).flag(PrivacySetting.TYPING_INDICATORS)) {
            return Set.of();
        }

        List<UUID> others = participants.findActiveMembers(conversationId).stream()
                .map(ParticipantEntity::getUserId)
                .filter(id -> !id.equals(actor.userId()))
                .toList();

        Set<UUID> raw = store.typingIn(conversationId, others);
        if (raw.isEmpty()) {
            return Set.of();
        }

        // Filter to members who share their own indicator. A member who has it off never wrote a key, so this is
        // belt and braces — and it is the check that keeps working if the write-side gate is ever relaxed.
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(raw);
        Set<UUID> visible = new LinkedHashSet<>();
        for (UUID candidate : raw) {
            PrivacySettings candidateSettings = settings.get(candidate);
            if (candidateSettings != null
                    && candidateSettings.flag(PrivacySetting.TYPING_INDICATORS)) {
                visible.add(candidate);
            }
        }
        return visible;
    }

    // ------------------------------------------------------------------ presence

    /** Heartbeat. Ungated: recording your own activity is not a disclosure. */
    public void heartbeat(NexoraPrincipal actor) {
        store.heartbeat(actor.userId());
    }

    public void goOffline(NexoraPrincipal actor) {
        store.goOffline(actor.userId());
    }

    /**
     * Presence for a set of accounts, filtered per account by their own settings.
     *
     * <p>Every requested id appears in the result. An account whose settings do not admit the viewer maps to
     * {@link Presence#hidden()} rather than being absent, so a client cannot infer "this person has presence
     * hidden" from a missing key — which would itself be a disclosure about their settings.
     */
    @Transactional(readOnly = true)
    public Map<UUID, Presence> presenceOf(NexoraPrincipal actor, List<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Map.of();
        }
        Set<UUID> unique = new LinkedHashSet<>(userIds);
        unique.remove(actor.userId());

        Map<UUID, PrivacySettings> settings = privacy.settingsOf(unique);
        Map<UUID, PresenceStore.Presence> raw = store.presenceOf(unique);

        Map<UUID, Presence> result = new HashMap<>();
        for (UUID targetId : unique) {
            PrivacySettings targetSettings = settings.get(targetId);
            if (targetSettings == null) {
                // Fail closed: an account we could not resolve is hidden, not visible.
                result.put(targetId, Presence.hidden());
                continue;
            }

            Relationship relationship = privacy.relationshipFor(actor, targetId);
            if (relationship.targetRestrictsViewer()) {
                // A restricted account does not see the restrictor's online status or last-active time. hidden() is
                // exactly what an account with presence switched off looks like, so the restriction itself is not
                // disclosed. This is also what the realtime presence-channel guard reads, so the subscription is
                // refused the same way.
                result.put(targetId, Presence.hidden());
                continue;
            }
            boolean maySeeOnline = targetSettings.level(PrivacySetting.SHOW_ONLINE_STATUS)
                    .satisfiedBy(relationship);
            boolean maySeeLastActive = targetSettings.level(PrivacySetting.SHOW_LAST_ACTIVE)
                    .satisfiedBy(relationship);

            PresenceStore.Presence actual =
                    raw.getOrDefault(targetId, PresenceStore.Presence.unknown());

            result.put(targetId, new Presence(
                    maySeeOnline && actual.online(),
                    maySeeLastActive ? actual.lastSeen() : null,
                    maySeeOnline));
        }
        return result;
    }

    /**
     * @param online     whether they are online <b>and</b> the viewer may know. False covers both "offline" and
     *                   "hidden", which is intended: the two must be indistinguishable
     * @param lastSeen   when they were last active, or null when hidden or unknown
     * @param visible    whether presence is shared with this viewer at all, so a client can render "last seen
     *                   hidden" differently from "offline" <b>for accounts that have opted in</b>. Note this does
     *                   leak the setting itself; it is exposed because the alternative is a client that renders a
     *                   permanently grey dot as "offline" and users who conclude presence is broken
     */
    public record Presence(boolean online, Instant lastSeen, boolean visible) {
        /** What an account that does not share presence with this viewer looks like. */
        public static Presence hidden() {
            return new Presence(false, null, false);
        }
    }
}
