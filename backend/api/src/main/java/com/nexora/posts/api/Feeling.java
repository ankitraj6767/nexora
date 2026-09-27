package com.nexora.posts.api;

import java.util.Locale;
import java.util.Optional;

/**
 * The feelings a post may carry — "feeling grateful", "celebrating".
 *
 * <h2>A closed catalogue, validated on the server</h2>
 * {@code posts_post.feeling} is a {@code varchar(40)}, and an open string there would be a second, unmoderated
 * body field: a place to put words the post's text was never checked for, rendered by every client in a
 * prominent spot beside the author's name. So the column only ever holds one of these keys, and the client
 * renders its own localised label and glyph for each. Adding one is a code change, reviewed like any other
 * piece of copy that appears under somebody's name.
 *
 * <p>Served to clients by {@code GET /api/v1/meta/feelings}, in declaration order, which is the order a picker
 * should show them in. {@code emoji} is a suggestion for clients without their own artwork; the key is the
 * contract.
 */
public enum Feeling {
    HAPPY("😊", Group.POSITIVE),
    LOVED("🥰", Group.POSITIVE),
    GRATEFUL("🙏", Group.POSITIVE),
    EXCITED("🤩", Group.POSITIVE),
    CELEBRATING("🎉", Group.POSITIVE),
    BLESSED("😇", Group.POSITIVE),
    PROUD("😌", Group.POSITIVE),
    MOTIVATED("💪", Group.POSITIVE),
    RELAXED("😎", Group.CALM),
    THINKING("🤔", Group.CALM),
    CURIOUS("🧐", Group.CALM),
    NOSTALGIC("🥹", Group.CALM),
    HOPEFUL("🌱", Group.CALM),
    TIRED("😴", Group.LOW),
    SAD("😢", Group.LOW),
    STRESSED("😣", Group.LOW),
    SICK("🤒", Group.LOW),
    FRUSTRATED("😤", Group.LOW),
    MISSING_SOMEONE("💭", Group.LOW);

    /** How a picker may group the catalogue. */
    public enum Group {
        POSITIVE, CALM, LOW
    }

    private final String emoji;
    private final Group group;

    Feeling(String emoji, Group group) {
        this.emoji = emoji;
        this.group = group;
    }

    public String emoji() {
        return emoji;
    }

    public Group group() {
        return group;
    }

    /** Case-insensitive lookup of a client-supplied key. Empty for anything not in the catalogue. */
    public static Optional<Feeling> parse(String raw) {
        if (raw == null || raw.isBlank()) {
            return Optional.empty();
        }
        String key = raw.strip().toUpperCase(Locale.ROOT);
        for (Feeling feeling : values()) {
            if (feeling.name().equals(key)) {
                return Optional.of(feeling);
            }
        }
        return Optional.empty();
    }
}
