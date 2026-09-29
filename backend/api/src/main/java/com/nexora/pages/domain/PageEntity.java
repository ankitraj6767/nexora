package com.nexora.pages.domain;

import com.nexora.pages.api.PageState;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * One page.
 *
 * <h2>The slug is immutable, for the same reason a community's is</h2>
 * Changing it breaks every link anybody has shared, and the old address would either 404 or — worse — become
 * claimable by somebody else. A page that needs a different name changes its name. The slug is also never
 * released on deletion, so a closed brand's address cannot be taken over.
 *
 * <h2>{@code owner_user_id} is a person, not a login</h2>
 * A page is a surface of a real account ({@code PRD.md} §7), not a separate credential. That is what makes the
 * role model meaningful — every action on a page is attributable to a person who can be held to it — and it is
 * why there is no "page password" anywhere in the schema.
 */
@Entity
@Table(name = "pages_page")
public class PageEntity {

    /** Matches {@code pages_page.name}. */
    public static final int NAME_MAX = 120;

    /** Matches {@code pages_page.description}. */
    public static final int DESCRIPTION_MAX = 2000;

    /** Matches {@code pages_page.category}. */
    public static final int CATEGORY_MAX = 48;

    /** Matches {@code pages_page_slug_format}. */
    private static final Pattern SLUG = Pattern.compile("^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$");

    /**
     * The call-to-action buttons a page may show.
     *
     * <p>A closed set rather than a free string, because each value is a promise the client renders as a button
     * and an unknown value is a button whose label nobody wrote. {@code CALL} and {@code EMAIL} are deliberately
     * present without a URL — they use the page's own contact fields, so a page cannot use a CTA to point a
     * "call us" button at somebody else's number.
     */
    public enum CallToAction {
        LEARN_MORE, SHOP_NOW, SIGN_UP, CONTACT_US, BOOK_NOW, DOWNLOAD, WATCH_VIDEO, CALL, EMAIL;

        static final Set<String> NAMES = Set.of(LEARN_MORE.name(), SHOP_NOW.name(), SIGN_UP.name(),
                CONTACT_US.name(), BOOK_NOW.name(), DOWNLOAD.name(), WATCH_VIDEO.name(),
                CALL.name(), EMAIL.name());

        /** Whether this CTA needs a {@code cta_url}. {@code CALL} and {@code EMAIL} use the contact fields. */
        public boolean needsUrl() {
            return this != CALL && this != EMAIL;
        }
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "slug", nullable = false, length = 60, updatable = false)
    private String slug;

    @Column(name = "name", nullable = false, length = NAME_MAX)
    private String name;

    @Column(name = "category", nullable = false, length = CATEGORY_MAX)
    private String category;

    @Column(name = "description", length = DESCRIPTION_MAX)
    private String description;

    @Column(name = "owner_user_id", nullable = false)
    private UUID ownerUserId;

    @Column(name = "avatar_media_id")
    private UUID avatarMediaId;

    @Column(name = "cover_media_id")
    private UUID coverMediaId;

    @Column(name = "contact_email", length = 320)
    private String contactEmail;

    @Column(name = "contact_phone", length = 20)
    private String contactPhone;

    @Column(name = "website_url", length = 500)
    private String websiteUrl;
    /** A postal or street address shown under "Contact" (V1064). Free text; see {@link PageContactRules}. */
    @Column(name = "contact_address", length = 300)
    private String contactAddress;

    @Column(name = "cta_type", length = 32)
    private String ctaType;

    @Column(name = "cta_url", length = 500)
    private String ctaUrl;

    @Column(name = "state", nullable = false, length = 16)
    private String state = PageState.DRAFT.name();

    @Column(name = "is_verified", nullable = false)
    private boolean verified;

    @Column(name = "follower_count", nullable = false)
    private int followerCount;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Maintained by the {@code pages_page_touch} trigger, so the database owns it. */
    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    protected PageEntity() {
        // JPA
    }

    public static PageEntity create(UUID id, String slug, String name, String category,
                                    String description, UUID ownerUserId, Instant now) {
        PageEntity page = new PageEntity();
        page.id = id;
        page.slug = slug;
        page.name = name;
        page.category = category;
        page.description = description;
        page.ownerUserId = ownerUserId;
        page.state = PageState.DRAFT.name();
        page.createdAt = now;
        return page;
    }

    public static String normaliseSlug(String raw) {
        return raw == null ? "" : raw.trim().toLowerCase(Locale.ROOT);
    }

    public static boolean isValidSlug(String slug) {
        return slug != null && SLUG.matcher(slug).matches();
    }

    public static boolean isValidCallToAction(String value) {
        return value != null && CallToAction.NAMES.contains(value);
    }

    // ------------------------------------------------------------------ behaviour

    public void rename(String name) {
        this.name = name;
    }

    public void describe(String description) {
        this.description = description;
    }

    public void categorise(String category) {
        this.category = category;
    }

    public void setAvatarMediaId(UUID avatarMediaId) {
        this.avatarMediaId = avatarMediaId;
    }

    public void setCoverMediaId(UUID coverMediaId) {
        this.coverMediaId = coverMediaId;
    }

    public void setContactEmail(String contactEmail) {
        this.contactEmail = contactEmail;
    }

    public void setContactPhone(String contactPhone) {
        this.contactPhone = contactPhone;
    }

    public void setWebsiteUrl(String websiteUrl) {
        this.websiteUrl = websiteUrl;
    }

    public void setContactAddress(String contactAddress) {
        this.contactAddress = contactAddress;
    }

    public String getContactAddress() {
        return contactAddress;
    }

    /**
     * Sets or clears the call to action.
     *
     * <p>Both fields move together. A {@code cta_type} with no url is a button that goes nowhere, and a url with
     * no type is a link nothing renders — so there is no way to set one without the other.
     */
    public void setCallToAction(CallToAction type, String url) {
        if (type == null) {
            this.ctaType = null;
            this.ctaUrl = null;
            return;
        }
        this.ctaType = type.name();
        this.ctaUrl = type.needsUrl() ? url : null;
    }

    /**
     * Moves the page's publication state.
     *
     * <p>Idempotent, and refuses nothing: every transition between the three states is legal. A page can be
     * unpublished and republished as often as its admins like, because the state is a presentation choice rather
     * than a lifecycle.
     */
    public void transitionTo(PageState next) {
        this.state = next.name();
    }

    /** Grants or revokes the badge. Staff-only at the service layer. */
    public void setVerified(boolean verified) {
        this.verified = verified;
    }

    /**
     * Sets the follower count from a counted total.
     *
     * <p>SET rather than adjust, so it is idempotent — the erasure participant re-runs from the beginning and a
     * decrement would drift downward on every pass.
     */
    public void setFollowerCount(int counted) {
        this.followerCount = Math.max(0, counted);
    }

    public void softDelete(Instant now) {
        if (deletedAt == null) {
            deletedAt = now;
        }
    }

    public void transferOwnership(UUID newOwnerUserId) {
        this.ownerUserId = newOwnerUserId;
    }

    // ------------------------------------------------------------------ questions

    public boolean isDeleted() {
        return deletedAt != null;
    }

    /** Whether somebody with no role may see this page. */
    public boolean isPubliclyVisible() {
        return !isDeleted() && getState().isPublic();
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

    public String getCategory() {
        return category;
    }

    public String getDescription() {
        return description;
    }

    public UUID getOwnerUserId() {
        return ownerUserId;
    }

    public UUID getAvatarMediaId() {
        return avatarMediaId;
    }

    public UUID getCoverMediaId() {
        return coverMediaId;
    }

    public String getContactEmail() {
        return contactEmail;
    }

    public String getContactPhone() {
        return contactPhone;
    }

    public String getWebsiteUrl() {
        return websiteUrl;
    }

    public String getCtaType() {
        return ctaType;
    }

    public String getCtaUrl() {
        return ctaUrl;
    }

    public PageState getState() {
        return PageState.valueOf(state);
    }

    public boolean isVerified() {
        return verified;
    }

    public int getFollowerCount() {
        return followerCount;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** Never prints the description or the contact fields. */
    @Override
    public String toString() {
        return "PageEntity[id=%s, slug=%s, state=%s, verified=%s, deleted=%s]"
                .formatted(id, slug, state, verified, deletedAt != null);
    }
}
