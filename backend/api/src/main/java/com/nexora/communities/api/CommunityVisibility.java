package com.nexora.communities.api;

/**
 * How discoverable a community is, and who may read what is inside it.
 *
 * <p>Mirrors the {@code communities_community_visibility_valid} check constraint exactly. Three values,
 * and the difference between the second and the third is the one that matters:
 *
 * <ul>
 *   <li>{@link #PUBLIC} — anyone, signed out included, can find it and read it.</li>
 *   <li>{@link #RESTRICTED} — the community's <em>existence and description</em> are public so somebody can
 *       decide whether to ask to join, but its content is members-only. This is the shape most real
 *       communities want, and having it is what stops people making a community private and then wondering
 *       why nobody joins.</li>
 *   <li>{@link #PRIVATE} — undiscoverable. Guessing the slug returns {@code 404}, not "this is private".
 *       A {@code 403} would confirm the community exists, and for a support group or a private family
 *       community that confirmation is the entire harm.</li>
 * </ul>
 *
 * <h2>This enum decides reads, never writes</h2>
 * Writing anything into a community always requires active membership regardless of visibility. A
 * {@link #PUBLIC} community is world-readable and is not world-writable — otherwise "public" would mean
 * "unmoderatable", which is the opposite of what a community is for.
 */
public enum CommunityVisibility {

    PUBLIC,
    RESTRICTED,
    PRIVATE;

    /** Whether a signed-out reader can see the community exists at all. */
    public boolean discoverableAnonymously() {
        return this == PUBLIC || this == RESTRICTED;
    }

    /** Whether the roster, announcements and posts are readable without membership. */
    public boolean contentReadableWithoutMembership() {
        return this == PUBLIC;
    }

    /**
     * Whether a denial must be shaped as {@code 404} rather than {@code 403}.
     *
     * <p>True only for {@link #PRIVATE}. For the other two the community's existence is already public, so a
     * {@code 403} discloses nothing that discovery does not — and an honest {@code 403} tells somebody they
     * need to join, which is actionable. Hiding a {@link #RESTRICTED} community behind a {@code 404} would
     * make its join button undiscoverable.
     */
    public boolean existenceIsSecret() {
        return this == PRIVATE;
    }

    public static java.util.Optional<CommunityVisibility> parse(String value) {
        if (value == null || value.isBlank()) {
            return java.util.Optional.empty();
        }
        try {
            return java.util.Optional.of(valueOf(value.trim().toUpperCase(java.util.Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return java.util.Optional.empty();
        }
    }
}
