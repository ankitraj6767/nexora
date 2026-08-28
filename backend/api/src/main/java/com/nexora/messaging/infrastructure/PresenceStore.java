package com.nexora.messaging.infrastructure;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Repository;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Typing indicators and online presence.
 *
 * <p><b>The two places where Redis is authoritative</b> ({@code adr/0003}). Everywhere else in Nexora the database
 * is the source of truth and Redis is a cache; here there is no database row at all, deliberately. Persisting a row
 * per keystroke or per heartbeat would be an enormous write volume for data that is worthless one second later, and
 * losing all of it costs nothing beyond everybody appearing offline for the length of a TTL.
 *
 * <p>That inversion is why every method here degrades to "nobody is typing, nobody is online" rather than throwing.
 * A Redis outage must not take messaging down: the message path itself does not touch this class, so a failure here
 * costs a presence dot and nothing else. Returning empty is the honest degradation — the alternative, propagating
 * the failure, would turn a cosmetic outage into a broken inbox.
 */
@Repository
public class PresenceStore {

    private static final Logger log = LoggerFactory.getLogger(PresenceStore.class);

    private static final String TYPING_PREFIX = "nexora:v1:typing:";
    private static final String ONLINE_PREFIX = "nexora:v1:online:";
    private static final String LAST_SEEN_PREFIX = "nexora:v1:last-seen:";

    /**
     * How long a typing signal lasts without a refresh.
     *
     * <p>Six seconds. Long enough that a normal typist does not flicker between keystrokes, short enough that
     * somebody who starts typing and closes the app stops appearing to type almost immediately — a stuck "typing…"
     * is worse than none, because it implies a reply that is not coming.
     */
    private static final Duration TYPING_TTL = Duration.ofSeconds(6);

    /**
     * How long an account stays "online" after its last heartbeat.
     *
     * <p>Forty-five seconds against a client heartbeat well inside that, so one dropped heartbeat on a flaky
     * connection does not flip somebody offline.
     */
    private static final Duration ONLINE_TTL = Duration.ofSeconds(45);

    /** Retained longer than presence, because "last seen 10 minutes ago" needs the value after it expires. */
    private static final Duration LAST_SEEN_TTL = Duration.ofDays(30);

    private final StringRedisTemplate redis;
    private final Clock clock;

    public PresenceStore(StringRedisTemplate redis, Clock clock) {
        this.redis = redis;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ typing

    /** Records that somebody is typing in a conversation. Refreshing is the same call. */
    public void startTyping(UUID conversationId, UUID userId) {
        try {
            redis.opsForValue().set(typingKey(conversationId, userId), "1", TYPING_TTL);
        } catch (RuntimeException e) {
            log.debug("Typing signal dropped: {}", e.toString());
        }
    }

    /**
     * Clears a typing signal early — on send, or on the client clearing its input.
     *
     * <p>Worth having even though the TTL would expire it: the moment somebody sends, the indicator should vanish,
     * and waiting up to six seconds makes the UI look like it is lagging behind a message that has already arrived.
     */
    public void stopTyping(UUID conversationId, UUID userId) {
        try {
            redis.delete(typingKey(conversationId, userId));
        } catch (RuntimeException e) {
            log.debug("Typing clear dropped: {}", e.toString());
        }
    }

    /**
     * Who is currently typing in a conversation, among the given candidates.
     *
     * <p>Takes the candidate list rather than scanning for a pattern. {@code KEYS}/{@code SCAN} against a prefix is
     * O(keyspace) and this is called on a read path; a multi-get over the handful of participants is O(members).
     * The caller has the participant list already.
     */
    public Set<UUID> typingIn(UUID conversationId, Collection<UUID> candidateIds) {
        if (candidateIds.isEmpty()) {
            return Set.of();
        }
        try {
            List<String> keys = candidateIds.stream()
                    .map(id -> typingKey(conversationId, id))
                    .toList();
            List<String> values = redis.opsForValue().multiGet(keys);
            if (values == null) {
                return Set.of();
            }
            Set<UUID> typing = new HashSet<>();
            List<UUID> ordered = List.copyOf(candidateIds);
            for (int i = 0; i < ordered.size() && i < values.size(); i++) {
                if (values.get(i) != null) {
                    typing.add(ordered.get(i));
                }
            }
            return typing;
        } catch (RuntimeException e) {
            log.debug("Typing read degraded to empty: {}", e.toString());
            return Set.of();
        }
    }

    // ------------------------------------------------------------------ presence

    /**
     * Heartbeat. Marks the account online and records the moment as its last seen time.
     *
     * <p>Both are written on every heartbeat, so "last seen" is correct the instant somebody goes offline rather
     * than being backfilled by a reaper that would have to notice the expiry.
     */
    public void heartbeat(UUID userId) {
        try {
            Instant now = clock.instant();
            redis.opsForValue().set(ONLINE_PREFIX + userId, "1", ONLINE_TTL);
            redis.opsForValue().set(LAST_SEEN_PREFIX + userId,
                    String.valueOf(now.toEpochMilli()), LAST_SEEN_TTL);
        } catch (RuntimeException e) {
            log.debug("Heartbeat dropped: {}", e.toString());
        }
    }

    /** Explicit sign-off, so closing the app does not leave somebody online for the TTL. */
    public void goOffline(UUID userId) {
        try {
            redis.delete(ONLINE_PREFIX + userId);
        } catch (RuntimeException e) {
            log.debug("Offline signal dropped: {}", e.toString());
        }
    }

    /**
     * Presence for a set of accounts.
     *
     * <p><b>Ungated.</b> The caller must apply {@code SHOW_ONLINE_STATUS} and {@code SHOW_LAST_ACTIVE} before
     * showing any of this to anybody — this store answers "is this account online", not "may this viewer know". The
     * gate lives in {@code PresenceService}, and it is not optional: presence is one of the most effective
     * stalking signals a social product can leak, which is why {@code SHOW_LAST_ACTIVE} defaults to
     * {@code NO_ONE}.
     */
    public Map<UUID, Presence> presenceOf(Collection<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Presence> result = new HashMap<>();
        try {
            List<UUID> ordered = List.copyOf(userIds);
            List<String> onlineValues = redis.opsForValue().multiGet(
                    ordered.stream().map(id -> ONLINE_PREFIX + id).toList());
            List<String> lastSeenValues = redis.opsForValue().multiGet(
                    ordered.stream().map(id -> LAST_SEEN_PREFIX + id).toList());

            for (int i = 0; i < ordered.size(); i++) {
                boolean online = onlineValues != null && i < onlineValues.size()
                        && onlineValues.get(i) != null;
                Instant lastSeen = null;
                if (lastSeenValues != null && i < lastSeenValues.size()
                        && lastSeenValues.get(i) != null) {
                    try {
                        lastSeen = Instant.ofEpochMilli(Long.parseLong(lastSeenValues.get(i)));
                    } catch (NumberFormatException ignored) {
                        // A corrupt value is treated as absent rather than failing the whole page.
                        lastSeen = null;
                    }
                }
                result.put(ordered.get(i), new Presence(online, lastSeen));
            }
        } catch (RuntimeException e) {
            log.debug("Presence read degraded to offline: {}", e.toString());
            for (UUID userId : userIds) {
                result.put(userId, Presence.unknown());
            }
        }
        return result;
    }

    private static String typingKey(UUID conversationId, UUID userId) {
        return TYPING_PREFIX + conversationId + ":" + userId;
    }

    /**
     * @param online   whether a heartbeat has landed inside the TTL
     * @param lastSeen when they were last active, or null if unknown. Null is common and correct: it is what an
     *                 account that has never connected since the key's retention window looks like
     */
    public record Presence(boolean online, Instant lastSeen) {
        /** What a Redis failure looks like: offline, unknown. Never "online" — that would be inventing a fact. */
        public static Presence unknown() {
            return new Presence(false, null);
        }
    }
}
