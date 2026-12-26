package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

/**
 * A community.
 *
 * <p>A group <b>is</b> a community. There is no separate "groups" module and no second table set
 * ({@code CANONICAL_DECISIONS.md} §4). Two names for one concept would mean two authorization surfaces, two
 * sets of moderation semantics, and a permanent question about which one a given screen is showing.
 *
 * <h2>The settings are set at creation, not bolted on later</h2>
 * {@code approvalRequired}, {@code postApprovalRequired} and {@code visibility} are decided when the
 * community is created. That is a product decision recorded in the schema comment: a community that exists
 * before anybody has decided how membership works is a community that will need moderation it has no tooling
 * for, and retrofitting an approval queue after 500 people have joined does not retroactively vet them.
 *
 * <h2>{@link #memberCount} is maintained, not counted</h2>
 * Incremented and decremented inside the same transaction as the membership row it describes, so the two
 * cannot drift without a rollback having occurred. A {@code COUNT(*)} on the roster would be correct and
 * would also be a scan on the one number every discovery card renders.
 *
 * <p>{@link #postCount} is maintained the same way and is <b>zero for every community today</b>: posting into
 * a community is not wired yet. It is not incremented by anything, and nothing reports it as though it were.
 *
 * <h2>Quarantine is not deletion</h2>
 * {@code quarantinedAt} removes a community from discovery and recommendation while leaving its members able
 * to read it. That distinction is the point: quarantine is applied when a community is being amplified to
 * people who did not choose it, and the remedy is to stop the amplification, not to lock out the people who
 * are already there and may be the ones reporting it.
 */
@Entity
// Do not overwrite unrelated concurrently committed owner/role/settings columns from a stale snapshot.
@org.hibernate.annotations.DynamicUpdate
@Table(name = "communities_community")
public class CommunityEntity {

    /** Matches {@code communities_community_slug_format}. Applied before the insert so the error is a field error. */
    public static final java.util.regex.Pattern SLUG_PATTERN =
            java.util.regex.Pattern.compile("^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$");

    public static final int NAME_MAX = 120;
    public static final int DESCRIPTION_MAX = 2000;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "slug", nullable = false, length = 60, updatable = false)
    private String slug;

    @Column(name = "name", nullable = false, length = NAME_MAX)
    private String name;

    @Column(name = "description", length = DESCRIPTION_MAX)
    private String description;

    @Column(name = "visibility", nullable = false, length = 16)
    private String visibility = CommunityVisibility.PUBLIC.name();

    @Column(name = "category", length = 48)
    private String category;

    @Column(name = "avatar_media_id")
    private UUID avatarMediaId;

    @Column(name = "cover_media_id")
    private UUID coverMediaId;

    /**
     * The owning account.
     *
     * <p>Updatable, because ownership can be transferred — but only by the owner, and only to an existing
     * member. Enforced in {@code CommunityService}, not here: an entity setter cannot know who is calling it.
     */
    @Column(name = "owner_id", nullable = false)
    private UUID ownerId;

    @Column(name = "member_count", nullable = false)
    private int memberCount;

    @Column(name = "post_count", nullable = false)
    private int postCount;

    @Column(name = "approval_required", nullable = false)
    private boolean approvalRequired;

    @Column(name = "post_approval_required", nullable = false)
    private boolean postApprovalRequired;

    @Column(name = "member_invite_enabled", nullable = false)
    private boolean memberInviteEnabled = true;

    // Existing owner/profile writes must never overwrite a more recent enforcement transition.
    // Production quarantine changes these columns only through the scoped infrastructure port.
    @Column(name = "quarantined_at", updatable = false)
    private Instant quarantinedAt;

    @Column(name = "quarantine_case_id", updatable = false)
    private UUID quarantineCaseId;

    @Column(name = "quarantine_decision_id", updatable = false)
    private UUID quarantineDecisionId;

    @Column(name = "quarantine_expires_at", updatable = false)
    private Instant quarantineExpiresAt;

    @Column(name = "quarantine_public_reason_code", updatable = false)
    private String quarantinePublicReasonCode;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Maintained by the {@code communities_community_touch} trigger, never by us. */
    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    /**
     * Soft delete.
     *
     * <p>Justified rather than habitual: a deleted community's moderation log and the reports filed against
     * its content have to survive the appeal window, and a hard delete would cascade them away
     * ({@code MODERATION_SYSTEM.md} §7.1). The slug is <b>not</b> released — reusing it would let somebody
     * claim the address of a community people already have links to.
     */
    @Column(name = "deleted_at")
    private Instant deletedAt;

    protected CommunityEntity() {
        // JPA
    }

    private CommunityEntity(UUID id, String slug, String name, String description,
                            CommunityVisibility visibility, String category, UUID ownerId,
                            boolean approvalRequired, boolean postApprovalRequired,
                            boolean memberInviteEnabled, Instant createdAt) {
        this.id = id;
        this.slug = slug;
        this.name = name;
        this.description = description;
        this.visibility = visibility.name();
        this.category = category;
        this.ownerId = ownerId;
        this.approvalRequired = approvalRequired;
        this.postApprovalRequired = postApprovalRequired;
        this.memberInviteEnabled = memberInviteEnabled;
        this.createdAt = createdAt;
        // The founder is the first member, and is counted here rather than by the membership write, so a
        // community can never be observed with a zero count and one member.
        this.memberCount = 1;
    }

    /**
     * Creates a community with its founder already counted.
     *
     * <p>A {@link CommunityVisibility#PRIVATE} community is forced to {@code approvalRequired}: an
     * undiscoverable community with an open door is only undiscoverable until one link is shared, and at that
     * point it is a public community that nobody can find and nobody is vetting. Forcing it here rather than
     * validating in the service means no call site can produce that combination.
     */
    public static CommunityEntity create(UUID id, String slug, String name, String description,
                                         CommunityVisibility visibility, String category, UUID ownerId,
                                         boolean approvalRequired, boolean postApprovalRequired,
                                         boolean memberInviteEnabled, Instant now) {
        boolean approval = approvalRequired || visibility == CommunityVisibility.PRIVATE;
        return new CommunityEntity(id, slug, name, description, visibility, category, ownerId,
                approval, postApprovalRequired, memberInviteEnabled, now);
    }

    /** Normalises a client-supplied slug. Never guesses: an invalid slug is rejected, not repaired. */
    public static String normaliseSlug(String raw) {
        return raw == null ? "" : raw.trim().toLowerCase(Locale.ROOT);
    }

    // ------------------------------------------------------------------ transitions

    public void rename(String newName) {
        this.name = newName;
    }

    public void describe(String newDescription) {
        this.description = newDescription;
    }

    public void categorise(String newCategory) {
        this.category = newCategory;
    }

    public void setAvatarMediaId(UUID mediaId) {
        this.avatarMediaId = mediaId;
    }

    public void setCoverMediaId(UUID mediaId) {
        this.coverMediaId = mediaId;
    }

    /**
     * Changes visibility.
     *
     * <p>Tightening is immediate and retroactive: a community that becomes {@code RESTRICTED} stops being
     * readable by non-members for its whole history, because visibility is evaluated at read time and never
     * baked into the content. Widening to {@code PUBLIC} does not force approval off — an owner who wants an
     * open public community turns both off deliberately.
     *
     * <p>Moving to {@code PRIVATE} turns approval on for the reason given on {@link #create}.
     */
    public void changeVisibility(CommunityVisibility newVisibility) {
        this.visibility = newVisibility.name();
        if (newVisibility == CommunityVisibility.PRIVATE) {
            this.approvalRequired = true;
        }
    }

    public void setApprovalRequired(boolean required) {
        // PRIVATE keeps its floor. Silently ignoring the change would be worse than refusing, so the service
        // refuses; this method exists for the cases where it is legal.
        this.approvalRequired = required || CommunityVisibility.PRIVATE.name().equals(visibility);
    }

    public void setPostApprovalRequired(boolean required) {
        this.postApprovalRequired = required;
    }

    public void setMemberInviteEnabled(boolean enabled) {
        this.memberInviteEnabled = enabled;
    }

    public void transferOwnership(UUID newOwnerId) {
        this.ownerId = newOwnerId;
    }

    /**
     * Adjusts the member counter.
     *
     * <p>Clamped at zero. The check constraint would refuse a negative value and take the whole transaction
     * down, which on a leave path means somebody cannot leave a community because its counter is already
     * wrong. Clamping keeps the user's action working; drift is a reconciliation problem, not a reason to
     * trap a member inside a community.
     */
    public void adjustMemberCount(int delta) {
        this.memberCount = Math.max(0, this.memberCount + delta);
    }

    /** Initial legacy fixture state; existing persisted rows are updated only by the moderation port. */
    public void quarantine(Instant now, UUID caseId) {
        this.quarantinedAt = now;
        this.quarantineCaseId = caseId;
    }

    public void liftQuarantine() {
        this.quarantinedAt = null;
        this.quarantineCaseId = null;
    }

    public void softDelete(Instant now) {
        if (this.deletedAt == null) {
            this.deletedAt = now;
        }
    }

    // ------------------------------------------------------------------ queries

    public boolean isDeleted() {
        return deletedAt != null;
    }

    public boolean isQuarantined() {
        return quarantinedAt != null;
    }

    /** Current snapshot; a legacy quarantine with no expiration remains indefinite. */
    public boolean isQuarantinedAt(Instant now) {
        return quarantinedAt != null && (quarantineExpiresAt == null || quarantineExpiresAt.isAfter(now));
    }

    /** True when this community should appear in discovery, search and recommendation. */
    public boolean isDiscoverable() {
        return !isDeleted() && !isQuarantined()
                && getVisibility().discoverableAnonymously();
    }

    public boolean isOwnedBy(UUID userId) {
        return userId != null && userId.equals(ownerId);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public String getSlug() {
        return slug;
    }

    public String getName() {
        return name;
    }

    public String getDescription() {
        return description;
    }

    public CommunityVisibility getVisibility() {
        return CommunityVisibility.valueOf(visibility);
    }

    public String getCategory() {
        return category;
    }

    public UUID getAvatarMediaId() {
        return avatarMediaId;
    }

    public UUID getCoverMediaId() {
        return coverMediaId;
    }

    public UUID getOwnerId() {
        return ownerId;
    }

    public int getMemberCount() {
        return memberCount;
    }

    public int getPostCount() {
        return postCount;
    }

    public boolean isApprovalRequired() {
        return approvalRequired;
    }

    public boolean isPostApprovalRequired() {
        return postApprovalRequired;
    }

    public boolean isMemberInviteEnabled() {
        return memberInviteEnabled;
    }

    public Instant getQuarantinedAt() {
        return quarantinedAt;
    }

    public Instant getQuarantineExpiresAt() {
        return quarantineExpiresAt;
    }

    public String getQuarantinePublicReasonCode() {
        return quarantinePublicReasonCode;
    }

    public UUID getQuarantineCaseId() {
        return quarantineCaseId;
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

    /** Never prints the name or description: both are user-supplied text. */
    @Override
    public String toString() {
        return "CommunityEntity[id=%s, slug=%s, visibility=%s, members=%d]"
                .formatted(id, slug, visibility, memberCount);
    }
}
