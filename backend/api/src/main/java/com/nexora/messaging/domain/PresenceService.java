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
     * Presence for a set of accounts, filtered per account by their own settings. Online visibility is
     * reciprocal when the viewer disables it entirely; last-active sharing is a separate subject setting.
     *
     * <p>Every requested id appears in the result. An account whose settings do not admit the viewer maps to
     * {@link Presence#hidden()} rather than being absent, so a client cannot infer "this person has presence
     * hidden" from a missing key — which would itself be a disclosure about their settings.
     */
    @Transactional
    public Map<UUID, Presence> presenceOf(NexoraPrincipal actor, List<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Map.of();
        }
        Set<UUID> unique = new LinkedHashSet<>(userIds);
        unique.remove(actor.userId());

        Set<UUID> settingsIds = new LinkedHashSet<>(unique);
        settingsIds.add(actor.userId());
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(settingsIds);
        PrivacySettings viewerSettings = settings.get(actor.userId());
        Map<UUID, Visibility> visibility = new HashMap<>();
        for (UUID targetId : unique) {
            visibility.put(targetId, visibility(actor, targetId, viewerSettings, settings.get(targetId)));
        }

        // Read activity only for accounts whose current settings allow at least one field.
        List<UUID> visibleIds = visibility.entrySet().stream()
                .filter(entry -> entry.getValue().online() || entry.getValue().lastActive())
                .map(Map.Entry::getKey).toList();
        Map<UUID, PresenceStore.Presence> raw = visibleIds.isEmpty() ? Map.of() : store.presenceOf(visibleIds);
        Map<UUID, Presence> result = new HashMap<>();
        for (UUID targetId : unique) {
            Visibility allowed = visibility.get(targetId);
            PresenceStore.Presence actual = raw.getOrDefault(targetId, PresenceStore.Presence.unknown());
            result.put(targetId, new Presence(
                    allowed.online() && actual.online(),
                    allowed.lastActive() ? actual.lastSeen() : null,
                    allowed.online()));
        }
        return result;
    }

    /**
     * Current online authorization shared by HTTP and realtime. It intentionally reads no activity key:
     * a subscription or delivery decision is about permission, not the current online/offline state.
     * Primary transaction so a previously granted subscription cannot rely on a stale replica.
     */
    @Transactional
    public boolean canSeeOnline(NexoraPrincipal actor, UUID targetId) {
        if (actor == null || actor.isAnonymous() || targetId == null) return false;
        if (actor.userId().equals(targetId)) return true;
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(Set.of(actor.userId(), targetId));
        return visibility(actor, targetId, settings.get(actor.userId()), settings.get(targetId)).online();
    }

    private Visibility visibility(NexoraPrincipal actor, UUID targetId,
                                  PrivacySettings viewerSettings, PrivacySettings targetSettings) {
        if (targetSettings == null) return Visibility.HIDDEN;
        Relationship relationship = privacy.relationshipFor(actor, targetId);
        if (relationship == null || relationship.blocked() || relationship.targetRestrictsViewer()) {
            return Visibility.HIDDEN;
        }
        boolean online = viewerSettings != null
                && viewerSettings.level(PrivacySetting.SHOW_ONLINE_STATUS) != PrivacyLevel.NO_ONE
                && targetSettings.level(PrivacySetting.SHOW_ONLINE_STATUS).satisfiedBy(relationship);
        boolean lastActive = targetSettings.level(PrivacySetting.SHOW_LAST_ACTIVE).satisfiedBy(relationship);
        return new Visibility(online, lastActive);
    }

    private record Visibility(boolean online, boolean lastActive) {
        private static final Visibility HIDDEN = new Visibility(false, false);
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
