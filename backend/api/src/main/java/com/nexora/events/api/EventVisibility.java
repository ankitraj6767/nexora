package com.nexora.events.api;

/**
 * Who an event is addressed to. Mirrors {@code events_event_visibility_valid}.
 *
 * <h2>Six values, and two of them are not audiences</h2>
 * {@code PUBLIC}, {@code FOLLOWERS}, {@code FRIENDS} and {@code CLOSE_FRIENDS} map one-to-one onto
 * {@link com.nexora.privacy.api.Audience} and are evaluated by the shared visibility algorithm. The other two do
 * not, and folding them in would be wrong:
 *
 * <ul>
 *   <li>{@code COMMUNITY} means "members of the community this event belongs to". That is a <b>container</b>
 *       question, not an audience one, and it composes with the host's own audience rather than replacing it —
 *       the same reason there is no {@code Audience.COMMUNITY} for posts. It is answered by
 *       {@code CommunityAccess} and passed to the evaluator as a {@code CommunityGate}.</li>
 *   <li>{@code PRIVATE} means "invitees only". Also not an audience: it is a per-item member list, and the
 *       members are the {@code events_invite} rows. It maps onto {@code Audience.CUSTOM} with the invite table as
 *       the custom-member source.</li>
 * </ul>
 *
 * <p>Getting either of those wrong has the same failure shape: an event that reads as {@code PUBLIC} on the
 * audience stage while its container or its invite list says otherwise, which is a private gathering with a
 * world-readable address.
 */
public enum EventVisibility {

    PUBLIC,
    FOLLOWERS,
    FRIENDS,
    CLOSE_FRIENDS,

    /** Members of the event's community. Requires {@code community_id}. */
    COMMUNITY,

    /** Invitees only. */
    PRIVATE;

    /**
     * The {@link com.nexora.privacy.api.Audience} this maps onto for the audience stage.
     *
     * <p>{@code COMMUNITY} maps to {@code PUBLIC} because the container gate is what narrows it — the audience
     * stage must not narrow it a second time, or a community event would be invisible to members who do not follow
     * the host. {@code PRIVATE} maps to {@code CUSTOM}, with the invite list as the member source.
     */
    public com.nexora.privacy.api.Audience toAudience() {
        return switch (this) {
            case PUBLIC, COMMUNITY -> com.nexora.privacy.api.Audience.PUBLIC;
            case FOLLOWERS -> com.nexora.privacy.api.Audience.FOLLOWERS;
            case FRIENDS -> com.nexora.privacy.api.Audience.FRIENDS;
            case CLOSE_FRIENDS -> com.nexora.privacy.api.Audience.CLOSE_FRIENDS;
            case PRIVATE -> com.nexora.privacy.api.Audience.CUSTOM;
        };
    }

    /** Whether this value requires a community, so the service can refuse the combination rather than the DB. */
    public boolean requiresCommunity() {
        return this == COMMUNITY;
    }

    /** Whether the invite list is the member source for the audience stage. */
    public boolean invitesAreTheAudience() {
        return this == PRIVATE;
    }

    /** Whether the event may appear on a discovery surface at all. */
    public boolean isDiscoverable() {
        return this == PUBLIC;
    }
}
