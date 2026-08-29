package com.nexora.platform.realtime;

import java.util.Optional;
import java.util.UUID;

/**
 * A realtime channel name, parsed.
 *
 * <p>The four namespaces are fixed by {@code SYSTEM_ARCHITECTURE.md} §3: {@code conversation:{id}},
 * {@code user:{id}}, {@code presence:{id}} and {@code community:{id}}. They are a closed set on purpose.
 * An open namespace — anything a client sends becomes a channel — is a covert broadcast bus: two accounts
 * that may not message each other could agree on {@code chat:secret} and talk through the gateway with no
 * membership check anywhere, because there would be nothing to check membership <em>of</em>.
 *
 * <h2>Why this is a value type in {@code platform} and not a string in the gateway</h2>
 * Both sides of the bus need it. The gateway parses what a client sends; {@code api} constructs channel
 * names when it publishes a fan-out notice. A shared type means the two cannot disagree about the
 * separator or the casing, which is the sort of mismatch that produces a gateway that authorises
 * {@code conversation:X} and a publisher that publishes to {@code conversations:X}, and no delivery and no
 * error anywhere.
 *
 * @param kind the namespace
 * @param id   the subject. Always a UUID: every one of the four namespaces is keyed by one, and accepting
 *             a free-form id would reopen the covert-channel hole above
 */
public record RealtimeChannel(Kind kind, UUID id) {

    public enum Kind {
        /** Messages, typing and receipts for one conversation. Guarded by conversation membership. */
        CONVERSATION("conversation"),
        /**
         * One account's own notifications. Guarded by identity: a session may subscribe to its own and to
         * nothing else, which is why the doc says "own notifications only".
         */
        USER("user"),
        /** One account's presence. Guarded by that account's own privacy settings, not by acquaintance. */
        PRESENCE("presence"),
        /** One community's activity. Guarded by community membership — see {@code ChannelSubscriptionGuard}. */
        COMMUNITY("community");

        private final String prefix;

        Kind(String prefix) {
            this.prefix = prefix;
        }

        public String prefix() {
            return prefix;
        }
    }

    public static RealtimeChannel conversation(UUID conversationId) {
        return new RealtimeChannel(Kind.CONVERSATION, conversationId);
    }

    public static RealtimeChannel user(UUID userId) {
        return new RealtimeChannel(Kind.USER, userId);
    }

    public static RealtimeChannel presence(UUID userId) {
        return new RealtimeChannel(Kind.PRESENCE, userId);
    }

    /**
     * Parses a channel name.
     *
     * <p>Strict, and deliberately returns empty rather than throwing: the caller is a frame handler that
     * turns absence into a {@code 4400} close, and an exception carrying a parse message would be one more
     * thing that could reach a client.
     *
     * <p>Rejects a name with more than one separator, an unknown prefix, or an id that is not a UUID. In
     * particular it rejects {@code conversation:} with an empty id, which {@code split} would otherwise
     * hand back as a one-element array.
     */
    public static Optional<RealtimeChannel> parse(String name) {
        if (name == null) {
            return Optional.empty();
        }
        int separator = name.indexOf(':');
        if (separator <= 0 || separator == name.length() - 1) {
            return Optional.empty();
        }
        String prefix = name.substring(0, separator);
        String rest = name.substring(separator + 1);
        if (rest.indexOf(':') >= 0) {
            return Optional.empty();
        }

        for (Kind candidate : Kind.values()) {
            if (candidate.prefix().equals(prefix)) {
                return parseId(rest).map(id -> new RealtimeChannel(candidate, id));
            }
        }
        return Optional.empty();
    }

    /**
     * Parses a UUID, requiring the canonical 8-4-4-4-12 form.
     *
     * <h2>Why {@code UUID.fromString} alone is not enough</h2>
     * It is lenient in a way almost nobody expects: it splits on {@code -} and parses each group as hex, so a
     * group shorter than its canonical width is accepted and zero-extended.
     * {@code 018f5b7c-1234-7890-abcd-ef012345678} — eleven characters in the last group instead of twelve —
     * parses happily into a <em>different</em> UUID than the one it looks like.
     *
     * <p>That is not a security hole here, because everything downstream uses the parsed value and its
     * canonical {@link #name()}: a sloppy id resolves to one specific channel, and the subscriber still has to
     * be authorised for it. It is an ambiguity, which is worth removing anyway — one channel with many
     * spellings means metrics, logs and a client's own {@code SUBBED} echo disagree about what it subscribed
     * to, and "the id in my log is not the id I sent" is a long afternoon.
     *
     * <p>Found by {@code RealtimeChannelTest}, which expected the short form to be refused and discovered it
     * was not.
     *
     * <p>Case-insensitive, because upper-case hex is a legitimate spelling of a UUID and a client that
     * upper-cases is not making a mistake. The parsed value is canonical either way.
     */
    private static Optional<UUID> parseId(String raw) {
        if (raw.length() != 36) {
            return Optional.empty();
        }
        try {
            UUID id = UUID.fromString(raw);
            return id.toString().equals(raw.toLowerCase(java.util.Locale.ROOT))
                    ? Optional.of(id)
                    : Optional.empty();
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }

    /** The wire name, which is also the Redis topic suffix. */
    public String name() {
        return kind.prefix() + ":" + id;
    }

    @Override
    public String toString() {
        return name();
    }
}
