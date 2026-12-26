package com.nexora.posts.domain;

import com.nexora.privacy.api.Audience;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * A post.
 *
 * <h2>{@code body} is plain text. Always.</h2>
 * Never HTML, never Markdown-rendered-to-HTML, never a rich-text blob. Mentions, hashtags and links live
 * in {@code posts_entity} as <em>code-point</em> offsets into this string. That single decision is what
 * makes stored XSS structurally impossible rather than merely defended: there is no markup to sanitise, so
 * there is no sanitiser to get wrong, and a client that renders the text as text cannot be attacked by it
 * ({@code THREAT_MODEL.md} §7.11).
 *
 * <p>Offsets are code points rather than UTF-16 units on purpose. Nexora's first market routinely mixes
 * Devanagari, Latin and emoji in one sentence, and a UTF-16 offset splits a surrogate pair — producing a
 * mention highlight that starts halfway through a character.
 *
 * <h2>Soft delete</h2>
 * {@code deletedAt} rather than a real delete, because content must survive the appeal window: a
 * successful appeal has to be able to restore something ({@code MODERATION_SYSTEM.md} §7.1). Every read
 * index is partial on {@code deleted_at IS NULL}, so deleted rows cost nothing on the hot path.
 */
@Entity
@Table(name = "posts_post")
public class PostEntity {

    public enum Kind {
        TEXT, IMAGE, GALLERY, VIDEO, GIF, POLL, LINK, REPOST, QUOTE, SHORT_VIDEO
    }

    /**
     * Where a post is in its lifecycle.
     *
     * <p>{@code PENDING_APPROVAL} is a community post awaiting a moderator's decision, and it exists as a
     * state rather than as a flag alongside {@code PUBLISHED} for one reason: every read path in this product
     * treats {@code PUBLISHED} as "visible". A held post carried as published-and-flagged would be in feeds and
     * in search while awaiting review, and each of those paths would have had to learn about a second column.
     * A state the existing {@code state = 'PUBLISHED'} predicates already exclude is one change instead of four.
     *
     * <p>It is only reachable for a post that has a {@code community_id} — {@code
     * posts_post_pending_needs_community} enforces that — because nothing would ever approve a held post
     * outside a community, and it would be invisible with no queue listing it.
     */
    public enum State {
        DRAFT, AWAITING_MEDIA, PUBLISHED, SCHEDULED, PENDING_APPROVAL
    }

    /**
     * Who may reply.
     *
     * <p>Set at compose time rather than buried in account settings, because most harassment arrives
     * through replies and the moment a person is most able to judge the risk is when they are writing the
     * thing. {@code MENTIONED} means only accounts named in the body.
     */
    public enum ReplySettings {
        EVERYONE, FOLLOWERS, FRIENDS, MENTIONED, NO_ONE
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "author_id", nullable = false, updatable = false)
    private UUID authorId;

    @Column(name = "author_page_id", updatable = false)
    private UUID authorPageId;

    @Column(name = "community_id", updatable = false)
    private UUID communityId;

    /**
     * The event whose discussion thread this post belongs to (V1062), or null. Raw uuid with no FK, like
     * {@code community_id}. Mutually exclusive with a community and with a page author
     * ({@code posts_post_event_exclusive}); gated by the event's own visibility in addition to the audience.
     */
    @Column(name = "event_id", updatable = false)
    private UUID eventId;

    @Column(name = "kind", nullable = false, length = 16)
    private String kind = Kind.TEXT.name();

    @Column(name = "body", length = 5000)
    private String body;

    @Column(name = "audience", nullable = false, length = 16)
    private String audience = Audience.FOLLOWERS.name();

    @Column(name = "reply_settings", nullable = false, length = 16)
    private String replySettings = ReplySettings.EVERYONE.name();

    @Column(name = "allow_reshare", nullable = false)
    private boolean allowReshare = true;

    @Column(name = "original_post_id", updatable = false)
    private UUID originalPostId;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.PUBLISHED.name();

    @Column(name = "scheduled_for")
    private Instant scheduledFor;

    @Column(name = "location_name", length = 160)
    private String locationName;

    /** Rounded to three decimal places (~110 m) before it ever reaches here. */
    @Column(name = "location_lat", precision = 8, scale = 3)
    private java.math.BigDecimal locationLat;

    @Column(name = "location_lon", precision = 8, scale = 3)
    private java.math.BigDecimal locationLon;

    @Column(name = "feeling", length = 40)
    private String feeling;

    @Column(name = "language", length = 10)
    private String language;

    /**
     * Denormalised counters.
     *
     * <p>Maintained by the reaction and comment paths. {@code reactions_counter_shard} is the
     * contention-free source for a viral post; this column is the cheap read for everything else and is
     * reconciled rather than trusted absolutely.
     */
    @Column(name = "reaction_count", nullable = false)
    private int reactionCount;

    /** Comment writes and erasure use the atomic posts port; stale ORM edits must never overwrite their delta. */
    @Column(name = "comment_count", nullable = false, updatable = false)
    private int commentCount;

    @Column(name = "share_count", nullable = false)
    private int shareCount;

    /**
     * Written only by {@code PostImpressionStore} in SQL ({@code impression_count + ?}). Not updatable here, so a
     * loaded entity that is later edited and flushed cannot write its stale copy back over increments that landed
     * in between — Hibernate writes every mapped column on update.
     */
    @Column(name = "impression_count", nullable = false, updatable = false)
    private long impressionCount;

    /** Estimated distinct viewers ({@code PostImpressionService}). Read-only here for the reason above. */
    @Column(name = "unique_viewer_count", nullable = false, insertable = false, updatable = false)
    private long uniqueViewerCount;

    /** 64-bit SimHash for near-duplicate detection across accounts. */
    @Column(name = "simhash")
    private Long simhash;

    /**
     * The body links to a domain on the SUSPICIOUS reputation list (V1037). Allowed and rendered like any other post;
     * read by the feed ranker's spam penalty as a demotion input. Recomputed on every body edit.
     */
    @Column(name = "link_suspicious", nullable = false)
    private boolean linkSuspicious;

    @Column(name = "edited_at")
    private Instant editedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    /**
     * When the author archived the post (V1060), or null. An archived post is hidden from everybody but its author
     * without being deleted: {@link PostVisibility} withholds it through the container stage, after the author
     * short-circuit, and every listing query excludes it so a page is not a page of holes.
     */
    @Column(name = "archived_at")
    private Instant archivedAt;

    /**
     * When a community moderator removed this published post from its community (V1078), or null. Always set together
     * with {@link #archivedAt}, which is what hides it — the container stage and every listing query already withhold
     * an archived post from everybody but its author — and this is what makes the hiding permanent: a removed post
     * cannot be unarchived. See {@link #removeFromCommunity}.
     */
    @Column(name = "community_removed_at")
    private Instant communityRemovedAt;

    /** {@code CommunityRemovalReason} name, shown to the author; null unless {@link #communityRemovedAt} is set. */
    @Column(name = "community_removal_reason", length = 24)
    private String communityRemovalReason;

    protected PostEntity() {
        // JPA
    }

    private PostEntity(UUID id, UUID authorId, Kind kind, String body, Audience audience,
                       ReplySettings replySettings, boolean allowReshare, String language,
                       Long simhash, Instant createdAt) {
        this.id = id;
        this.authorId = authorId;
        this.kind = kind.name();
        this.body = body;
        this.audience = audience.name();
        this.replySettings = replySettings.name();
        this.allowReshare = allowReshare;
        this.language = language;
        this.simhash = simhash;
        this.state = State.PUBLISHED.name();
        this.createdAt = createdAt;
    }

    public static PostEntity publish(UUID id, UUID authorId, Kind kind, String body,
                                     Audience audience, ReplySettings replySettings,
                                     boolean allowReshare, String language, Long simhash,
                                     Instant now) {
        return new PostEntity(id, authorId, kind, body, audience, replySettings, allowReshare,
                language, simhash, now);
    }

    /**
     * A post published into a community.
     *
     * <p>A separate factory for the same two reasons {@link #share} is one: {@code community_id} is
     * {@code updatable = false} and must be set at construction, and the initial state is not always
     * {@code PUBLISHED} — a community with {@code post_approval_required} holds the post at
     * {@link State#PENDING_APPROVAL} until a moderator decides. Widening {@link #publish} with two more
     * arguments would let a caller build an ordinary post in a pending state, which
     * {@code posts_post_pending_needs_community} would then refuse as a constraint violation rather than a
     * compile error.
     *
     * <h2>The audience is still the author's</h2>
     * Membership of the community is an <em>additional</em> gate applied at read time, never a replacement for
     * the audience. So a post written into a community with a {@code FRIENDS} audience is visible to people who
     * are both in the community and friends with the author — the narrower of the two, which is the only safe
     * composition. This is why no {@code Audience.COMMUNITY} value was added; see the class comment on
     * {@code Audience} and {@code CANONICAL_DECISIONS.md} section 6.
     *
     * @param communityId the community. Required — an ordinary post uses {@link #publish}
     * @param heldForApproval true when the community reviews posts before they appear
     */
    public static PostEntity publishToCommunity(UUID id, UUID authorId, Kind kind, String body,
                                                Audience audience, ReplySettings replySettings,
                                                boolean allowReshare, String language, Long simhash,
                                                UUID communityId, boolean heldForApproval,
                                                Instant now) {
        if (communityId == null) {
            throw new IllegalArgumentException(
                    "publishToCommunity() requires a community; use publish() for an ordinary post");
        }
        PostEntity post = new PostEntity(id, authorId, kind, body, audience, replySettings,
                allowReshare, language, simhash, now);
        post.communityId = communityId;
        if (heldForApproval) {
            post.state = State.PENDING_APPROVAL.name();
        }
        return post;
    }

    /**
     * A post written into an event's discussion thread (V1062).
     *
     * <p>A separate factory for the reason {@link #publishToCommunity} is one: {@code event_id} is
     * {@code updatable = false}. Always published immediately — an event has no approval queue; its hosts remove
     * entries after the fact instead.
     *
     * @param eventId the event. Required — an ordinary post uses {@link #publish}
     */
    public static PostEntity publishToEvent(UUID id, UUID authorId, Kind kind, String body,
                                            Audience audience, ReplySettings replySettings,
                                            boolean allowReshare, String language, Long simhash,
                                            UUID eventId, Instant now) {
        if (eventId == null) {
            throw new IllegalArgumentException(
                    "publishToEvent() requires an event; use publish() for an ordinary post");
        }
        PostEntity post = new PostEntity(id, authorId, kind, body, audience, replySettings,
                allowReshare, language, simhash, now);
        post.eventId = eventId;
        return post;
    }

    /**
     * A post published as a page.
     *
     * <p>A separate factory for the same reason {@link #publishToCommunity} is one: {@code author_page_id} is
     * {@code updatable = false} and must be set at construction. Widening {@link #publish} with another nullable
     * id would let any caller turn an ordinary post into a page post by passing one more argument, and the two
     * are not variations of each other — a page post carries different audience rules, a different fan-out
     * target and a different author in the projection.
     *
     * <h2>authorId is still an account, and still required</h2>
     * {@code authorId} holds whoever pressed publish, not the page. That is what a moderation case, a rate limit,
     * a posting restriction and the audit trail act on, and none of them can act on a page: a page holds no
     * session, cannot be suspended and cannot answer for what it said. Which operator it was is then withheld
     * from {@code PostView} — see {@code PostService.viewOf} — so the record exists for accountability without
     * being public. {@code V1022} states the same thing on the column.
     *
     * <h2>PUBLIC, and not the author's ceiling</h2>
     * Refused here rather than narrowed, and {@code posts_post_page_is_public} refuses it again in the database.
     * Every audience narrower than {@code PUBLIC} is defined by the <em>author's</em> relationship graph, and on
     * a page post the author is an employee: a {@code FRIENDS} page post would be a brand announcement visible
     * to one operator's friends. There is no narrower audience a page could set that would mean what a reader
     * would take it to mean, so the honest options are {@code PUBLIC} or a refusal.
     *
     * @param authorPageId the page. Required — an ordinary post uses {@link #publish}
     * @param authorId     the account publishing on the page's behalf. Required
     * @throws IllegalArgumentException when the page is absent or the audience is not {@code PUBLIC}
     */
    public static PostEntity publishAsPage(UUID id, UUID authorId, UUID authorPageId, Kind kind,
                                           String body, Audience audience,
                                           ReplySettings replySettings, boolean allowReshare,
                                           String language, Long simhash, Instant now) {
        if (authorPageId == null) {
            throw new IllegalArgumentException(
                    "publishAsPage() requires a page; use publish() for a post by an account");
        }
        if (audience != Audience.PUBLIC) {
            // Mirrors posts_post_page_is_public. Refused here so the message names the problem rather than
            // surfacing as a constraint violation.
            throw new IllegalArgumentException(
                    "A page post is PUBLIC; " + audience + " is defined by the author's own graph");
        }
        PostEntity post = new PostEntity(id, authorId, kind, body, audience, replySettings,
                allowReshare, language, simhash, now);
        post.authorPageId = authorPageId;
        return post;
    }

    /**
     * A repost or a quote of an existing post.
     *
     * <p>A separate factory rather than an extra argument on {@link #publish}, because
     * {@code original_post_id} is {@code updatable = false} and must therefore be set at construction —
     * and because the database enforces
     * {@code (kind IN ('REPOST','QUOTE')) = (original_post_id IS NOT NULL)}. One factory that could produce
     * either shape would let a caller build a {@code TEXT} post with an original, or a {@code REPOST}
     * without one, and discover the mistake as a constraint violation rather than a compile error.
     *
     * @param kind           must be {@link Kind#REPOST} or {@link Kind#QUOTE}; anything else is refused here
     *                       rather than by the check constraint
     * @param body           null for a {@code REPOST} — a repost carries no words of its own, which is the
     *                       whole distinction from a quote
     * @param originalPostId the post being shared. Already resolved to the root by the caller for a repost,
     *                       so chains do not grow
     */
    public static PostEntity share(UUID id, UUID authorId, Kind kind, UUID originalPostId, String body,
                                   Audience audience, ReplySettings replySettings,
                                   boolean allowReshare, String language, Long simhash,
                                   Instant now) {
        if (kind != Kind.REPOST && kind != Kind.QUOTE) {
            throw new IllegalArgumentException(
                    "share() builds a REPOST or a QUOTE, not a " + kind);
        }
        if (originalPostId == null) {
            throw new IllegalArgumentException(kind + " requires an original post");
        }
        if (originalPostId.equals(id)) {
            // Mirrors posts_post_no_self_repost. Refused here so the message names the problem.
            throw new IllegalArgumentException("A post cannot share itself");
        }
        if (kind == Kind.REPOST && body != null && !body.isBlank()) {
            throw new IllegalArgumentException(
                    "A REPOST carries no body; use QUOTE when there is something to say");
        }
        PostEntity post = new PostEntity(id, authorId, kind, body, audience, replySettings,
                allowReshare, language, simhash, now);
        post.originalPostId = originalPostId;
        return post;
    }

    // ------------------------------------------------------------------ transitions

    /**
     * Edits the body.
     *
     * <p>Sets {@code editedAt}, which clients must surface. An edit that is invisible to readers is a way
     * to change what a widely-shared post said after the fact, which is a misinformation vector rather
     * than a convenience.
     */
    public void edit(String newBody, Long newSimhash, Instant now) {
        this.body = newBody;
        this.simhash = newSimhash;
        markEdited(now);
    }

    /** Records the link-reputation verdict for the current body. See {@link #linkSuspicious}. */
    public void setLinkSuspicious(boolean linkSuspicious) {
        this.linkSuspicious = linkSuspicious;
    }

    public boolean isLinkSuspicious() {
        return linkSuspicious;
    }

    /**
     * Records that readers must be told this post changed.
     *
     * <p>Not for a post that is still scheduled: nobody has read it yet, so there is nothing a reader could be
     * misled about, and an "edited" badge on a post's first appearance would be noise.
     */
    public void markEdited(Instant now) {
        if (!isScheduled()) {
            this.editedAt = now;
        }
    }

    /**
     * Changes the audience.
     *
     * <p>Deliberately separate from {@link #edit}: narrowing an audience is not an edit and must not mark
     * the post as edited, or every privacy tightening would look to readers like the text had changed.
     */
    public void changeAudience(Audience newAudience) {
        this.audience = newAudience.name();
    }

    public void changeReplySettings(ReplySettings newSettings) {
        this.replySettings = newSettings.name();
    }

    public void softDelete(Instant now) {
        if (this.deletedAt == null) {
            this.deletedAt = now;
        }
    }

    /** Restores a soft-deleted post. Used only by a successful appeal. */
    public void restore() {
        this.deletedAt = null;
    }

    /**
     * Archives the post. Idempotent: a second call keeps the first timestamp, so the archive list's order (and its
     * cursor) does not move under a retried request.
     *
     * @return whether the post was not archived before this call
     */
    public boolean archive(Instant now) {
        if (this.archivedAt != null) {
            return false;
        }
        this.archivedAt = now;
        return true;
    }

    /**
     * Restores an archived post to its audience. @return whether it was archived before this call
     *
     * <p>Never for a post a community moderator removed ({@link #isRemovedByCommunity()}): that archive is theirs, not
     * the author's, and {@code posts_post_community_removal_consistent} refuses the write. The service refuses first,
     * with a message; this guard is what stops any other caller reaching the constraint.
     */
    public boolean unarchive() {
        if (this.archivedAt == null || this.communityRemovedAt != null) {
            return false;
        }
        this.archivedAt = null;
        return true;
    }

    /**
     * Removes this published community post from its community on a moderator's decision (V1078).
     *
     * <p>Archives it (keeping an archive time the author already set, though a caller never reaches here for an archived
     * post) and records why. Idempotent: a second removal keeps the first time and reason, so a second moderator's
     * click neither rewrites the reason the author was told nor raises a second event.
     *
     * @return whether the post was not removed before this call
     */
    public boolean removeFromCommunity(com.nexora.posts.api.CommunityRemovalReason reason, Instant now) {
        if (this.communityRemovedAt != null) {
            return false;
        }
        if (this.communityId == null) {
            throw new IllegalStateException("Only a community post can be removed from a community");
        }
        this.communityRemovedAt = now;
        this.communityRemovalReason = reason.name();
        if (this.archivedAt == null) {
            this.archivedAt = now;
        }
        return true;
    }

    public boolean isRemovedByCommunity() {
        return communityRemovedAt != null;
    }

    public Instant getCommunityRemovedAt() {
        return communityRemovedAt;
    }

    public com.nexora.posts.api.CommunityRemovalReason getCommunityRemovalReason() {
        return communityRemovalReason == null ? null
                : com.nexora.posts.api.CommunityRemovalReason.parse(communityRemovalReason).orElse(
                        com.nexora.posts.api.CommunityRemovalReason.OTHER);
    }

    public boolean isArchived() {
        return archivedAt != null;
    }

    public Instant getArchivedAt() {
        return archivedAt;
    }

    /**
     * Sets or clears the location.
     *
     * <h2>Coordinates are rounded here, not trusted to the caller</h2>
     * To three decimal places (about 110 m of latitude), which is what {@code posts_post.location_lat} has always
     * said happens "in application code" — and until this method did it, nothing did. The rounding is the privacy
     * control: a post must never carry a coordinate precise enough to identify a front door, and a control that
     * lives in each caller is a control the next caller forgets. {@code HALF_UP} so the rounding is the one a
     * reader would do by hand.
     *
     * <p>Coordinates come as a pair or not at all — a latitude without a longitude names a line around the planet,
     * which is not a place. A name alone is allowed ("Home", "Bengaluru") and is the common case.
     *
     * @param name trimmed; blank means none. At most {@link #LOCATION_NAME_MAX} code points
     * @throws IllegalArgumentException for an out-of-range or half-supplied coordinate, or an over-long name. The
     *         service turns these into field-shaped validation errors; reaching here with one is a caller bug
     */
    public void setLocation(String name, Double lat, Double lon) {
        String trimmed = name == null ? null : name.strip();
        if (trimmed != null && trimmed.isEmpty()) {
            trimmed = null;
        }
        if (trimmed != null && trimmed.codePointCount(0, trimmed.length()) > LOCATION_NAME_MAX) {
            throw new IllegalArgumentException("Location name longer than " + LOCATION_NAME_MAX);
        }
        if ((lat == null) != (lon == null)) {
            throw new IllegalArgumentException("Latitude and longitude come as a pair");
        }
        if (lat != null && (!Double.isFinite(lat) || lat < -90 || lat > 90)) {
            throw new IllegalArgumentException("Latitude out of range");
        }
        if (lon != null && (!Double.isFinite(lon) || lon < -180 || lon > 180)) {
            throw new IllegalArgumentException("Longitude out of range");
        }
        this.locationName = trimmed;
        this.locationLat = lat == null ? null : round(lat);
        this.locationLon = lon == null ? null : round(lon);
    }

    /** Clears the location entirely. */
    public void clearLocation() {
        this.locationName = null;
        this.locationLat = null;
        this.locationLon = null;
    }

    /** Three decimal places, half up. Package-visible for the test that pins the rule. */
    static java.math.BigDecimal round(double coordinate) {
        return java.math.BigDecimal.valueOf(coordinate).setScale(3, java.math.RoundingMode.HALF_UP);
    }

    /** @param value a key from {@link com.nexora.posts.api.Feeling}, already validated; null clears */
    public void setFeeling(String value) {
        this.feeling = value;
    }

    /** Longest location name the column holds. */
    public static final int LOCATION_NAME_MAX = 160;

    // ------------------------------------------------------------------ scheduling

    /**
     * Holds a freshly built post until {@code publishAt}.
     *
     * <p>Only from the initial {@code PUBLISHED} state of a post that has not been saved yet, because that is the
     * only moment it is safe: nothing has been fanned out, indexed or notified. {@code posts_post_scheduled_pair}
     * requires {@code scheduled_for} exactly when the state is {@code SCHEDULED}, so the two move together here.
     */
    public void holdUntil(Instant publishAt) {
        if (!isPublished() || publishAt == null) {
            throw new IllegalStateException("Only a new, unpublished post can be scheduled");
        }
        this.state = State.SCHEDULED.name();
        this.scheduledFor = publishAt;
    }

    /** Moves a scheduled post's publication time. Only while it is still scheduled. */
    public void reschedule(Instant publishAt) {
        if (!isScheduled() || publishAt == null) {
            throw new IllegalStateException("Only a scheduled post can be rescheduled");
        }
        this.scheduledFor = publishAt;
    }

    public boolean isScheduled() {
        return State.SCHEDULED.name().equals(state);
    }

    /** Whether the author may still edit, given the configured window. */
    public boolean withinEditWindow(Instant now, Duration window) {
        return createdAt.plus(window).isAfter(now);
    }

    public boolean isDeleted() {
        return deletedAt != null;
    }

    public boolean isPublished() {
        return State.PUBLISHED.name().equals(state);
    }

    /** Whether this post is a community post waiting on a moderator. */
    public boolean isPendingApproval() {
        return State.PENDING_APPROVAL.name().equals(state);
    }

    /** Whether this post belongs to a community. */
    public boolean isInCommunity() {
        return communityId != null;
    }

    /** Whether this post belongs to an event's discussion thread. */
    public boolean isInEvent() {
        return eventId != null;
    }

    /** The event whose discussion this post is in, or null. */
    public UUID getEventId() {
        return eventId;
    }

    /**
     * Releases a held community post.
     *
     * <p>Only from {@link State#PENDING_APPROVAL}, and the guard is not defensive noise: approving an already
     * published post would be a second fan-out of the same post, and approving a deleted one would resurrect
     * it. Both are reachable from a moderator double-tapping a queue whose row is already gone, which is the
     * normal way this gets called twice.
     *
     * @return true when this call performed the transition, false when it was already published — so the
     *         caller can make the surrounding work (fan-out, the post counter) happen exactly once
     */
    public boolean approve() {
        if (!isPendingApproval()) {
            return false;
        }
        this.state = State.PUBLISHED.name();
        return true;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    public UUID getAuthorPageId() {
        return authorPageId;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public Kind getKind() {
        return Kind.valueOf(kind);
    }

    public String getBody() {
        return body;
    }

    public Audience getAudience() {
        return Audience.valueOf(audience);
    }

    public ReplySettings getReplySettings() {
        return ReplySettings.valueOf(replySettings);
    }

    public boolean isAllowReshare() {
        return allowReshare;
    }

    public UUID getOriginalPostId() {
        return originalPostId;
    }

    public State getState() {
        return State.valueOf(state);
    }

    public Instant getScheduledFor() {
        return scheduledFor;
    }

    public String getLocationName() {
        return locationName;
    }

    public java.math.BigDecimal getLocationLat() {
        return locationLat;
    }

    public java.math.BigDecimal getLocationLon() {
        return locationLon;
    }

    public String getFeeling() {
        return feeling;
    }

    public String getLanguage() {
        return language;
    }

    public int getReactionCount() {
        return reactionCount;
    }

    public int getCommentCount() {
        return commentCount;
    }

    public int getShareCount() {
        return shareCount;
    }

    public long getImpressionCount() {
        return impressionCount;
    }

    public long getUniqueViewerCount() {
        return uniqueViewerCount;
    }

    public Long getSimhash() {
        return simhash;
    }

    public Instant getEditedAt() {
        return editedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public Instant getDeletedAt() {
        return deletedAt;
    }

    /** Never prints the body: it is user content and this can reach a log line. */
    @Override
    public String toString() {
        return "PostEntity[id=%s, authorId=%s, kind=%s, audience=%s, deleted=%s]"
                .formatted(id, authorId, kind, audience, isDeleted());
    }
}
