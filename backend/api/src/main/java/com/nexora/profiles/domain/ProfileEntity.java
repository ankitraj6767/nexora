package com.nexora.profiles.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * The presentation half of an account.
 *
 * <p>Separate from {@code identity_user} on purpose. {@code identity_user} is read on nearly every
 * request to resolve the principal, so it is kept narrow enough to stay in cache; a 300-character bio and
 * a generated {@code tsvector} on the same row would evict it. A row here is optional — a new account has
 * none until it edits something, and absent means "nothing filled in", not an error.
 *
 * <p>{@code avatarMediaId} and {@code coverMediaId} are bare UUIDs referencing {@code media_asset} with
 * no foreign key, because {@code media} is separately extractable ({@code MODULE_BOUNDARIES.md} rule 3).
 */
@Entity
@Table(name = "profiles_profile")
public class ProfileEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "bio", length = 300)
    private String bio;

    @Column(name = "pronouns", length = 40)
    private String pronouns;

    /** City-level free text. Nexora never stores a precise home coordinate. */
    @Column(name = "location_text", length = 120)
    private String locationText;

    @Column(name = "website_url", length = 500)
    private String websiteUrl;

    @Column(name = "avatar_media_id")
    private UUID avatarMediaId;

    @Column(name = "cover_media_id")
    private UUID coverMediaId;

    /**
     * A 20-byte gradient placeholder.
     *
     * <p>So a feed never shows a grey rectangle while an avatar loads on a slow connection — which is the
     * difference between "loading" and "broken" to a user on a 3G link.
     */
    @Column(name = "avatar_blurhash", length = 64)
    private String avatarBlurhash;

    @Column(name = "workplace", length = 120)
    private String workplace;

    @Column(name = "education", length = 120)
    private String education;

    @Column(name = "is_verified", nullable = false)
    private boolean verified;

    /**
     * Whether the birthday, when {@code privacy.profile.birthday_visibility} shows it at all, includes the year
     * (V1074). Off by default: month and day are enough for a greeting, and the year is what makes a date of birth
     * useful to somebody answering a bank's security question.
     */
    @Column(name = "show_birth_year", nullable = false)
    private boolean showBirthYear;

    @Column(name = "verified_at")
    private Instant verifiedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    protected ProfileEntity() {
        // JPA
    }

    public ProfileEntity(UUID userId, Instant createdAt) {
        this.userId = userId;
        this.createdAt = createdAt;
    }

    /**
     * Applies an edit.
     *
     * <p>Each parameter is a {@link java.util.Optional}: empty means "leave alone" and a present empty
     * string means "clear". Without that distinction a PATCH cannot express clearing a field, and clients
     * end up sending the whole object back — which is how one user's stale form overwrites another tab's
     * edit.
     */
    public void apply(java.util.Optional<String> newBio,
                      java.util.Optional<String> newPronouns,
                      java.util.Optional<String> newLocation,
                      java.util.Optional<String> newWebsite,
                      java.util.Optional<String> newWorkplace,
                      java.util.Optional<String> newEducation) {
        newBio.ifPresent(value -> this.bio = blankToNull(value));
        newPronouns.ifPresent(value -> this.pronouns = blankToNull(value));
        newLocation.ifPresent(value -> this.locationText = blankToNull(value));
        newWebsite.ifPresent(value -> this.websiteUrl = blankToNull(value));
        newWorkplace.ifPresent(value -> this.workplace = blankToNull(value));
        newEducation.ifPresent(value -> this.education = blankToNull(value));
    }

    public void setAvatar(UUID mediaId, String blurhash) {
        this.avatarMediaId = mediaId;
        this.avatarBlurhash = blurhash;
    }

    public void setCover(UUID mediaId) {
        this.coverMediaId = mediaId;
    }

    /** Mirrors the first profile link (V1074); null when there are none. */
    public void setWebsiteUrl(String url) {
        this.websiteUrl = blankToNull(url);
    }

    public void setShowBirthYear(boolean showBirthYear) {
        this.showBirthYear = showBirthYear;
    }

    public boolean isShowBirthYear() {
        return showBirthYear;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }

    public UUID getUserId() {
        return userId;
    }

    public String getBio() {
        return bio;
    }

    public String getPronouns() {
        return pronouns;
    }

    public String getLocationText() {
        return locationText;
    }

    public String getWebsiteUrl() {
        return websiteUrl;
    }

    public UUID getAvatarMediaId() {
        return avatarMediaId;
    }

    public UUID getCoverMediaId() {
        return coverMediaId;
    }

    public String getAvatarBlurhash() {
        return avatarBlurhash;
    }

    public String getWorkplace() {
        return workplace;
    }

    public String getEducation() {
        return education;
    }

    public boolean isVerified() {
        return verified;
    }

    public Instant getVerifiedAt() {
        return verifiedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    @Override
    public String toString() {
        return "ProfileEntity[userId=%s, verified=%s]".formatted(userId, verified);
    }
}
