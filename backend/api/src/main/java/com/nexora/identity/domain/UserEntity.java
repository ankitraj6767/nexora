package com.nexora.identity.domain;

import com.nexora.platform.security.NexoraPrincipal;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;

import java.time.Instant;
import java.time.LocalDate;
import java.time.Period;
import java.util.UUID;

/**
 * The account.
 *
 * <p>Owned by the {@code identity} module. Deliberately narrow: it answers "does this account exist,
 * what state is it in, and may it act". Presentation lives in {@code profiles_profile} and
 * credentials in {@code auth_credential}, so the table read on <em>every</em> request stays small
 * enough to stay in cache and never sits next to a password hash.
 */
@Entity
@Table(name = "identity_user")
public class UserEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "handle", nullable = false, length = 24)
    private String handle;

    /**
     * Confusable skeleton of the handle, unique.
     *
     * <p>Two handles that look identical to a human collapse to the same value here, so a lookalike
     * of a verified account is rejected at registration rather than discovered from a report
     * ({@code THREAT_MODEL.md} T-30).
     */
    @Column(name = "handle_normalized", nullable = false, length = 64)
    private String handleNormalized;

    @Column(name = "display_name", nullable = false, length = 50)
    private String displayName;

    @Enumerated(EnumType.STRING)
    @Column(name = "state", nullable = false, length = 24)
    private NexoraPrincipal.AccountState state = NexoraPrincipal.AccountState.PENDING_VERIFICATION;

    @Column(name = "account_type", nullable = false, length = 16)
    private String accountType = "PERSONAL";

    /** Write-once at signup. A self-service change would be an age-gate bypass (T-35). */
    @Column(name = "birth_date")
    private LocalDate birthDate;

    @Enumerated(EnumType.STRING)
    @Column(name = "age_band", length = 16)
    private NexoraPrincipal.AgeBand ageBand;

    @Column(name = "region", nullable = false, length = 16)
    private String region = "ROW";

    @Column(name = "country_code", length = 2)
    private String countryCode;

    @Column(name = "locale", nullable = false, length = 10)
    private String locale = "en-IN";

    @Column(name = "timezone", nullable = false, length = 64)
    private String timezone = "Asia/Kolkata";

    /**
     * The languages this person reads posts in, most preferred first, comma-separated ISO-639-1 codes
     * ({@code hi,en}); null for no preference (V1073). A delimited string rather than an array because it is at
     * most ten two-letter codes, read whole and written whole, and the CHECK in V1073 pins the shape.
     */
    @Column(name = "content_languages", length = 29)
    private String contentLanguages;

    /** Stored for clients; nothing on the server translates yet (V1073). */
    @Column(name = "translate_automatically", nullable = false)
    private boolean translateAutomatically;

    /** Cross-module reference. Bare UUID with no FK by design ({@code MODULE_BOUNDARIES.md} rule 3). */
    @Column(name = "registration_cluster_id")
    private UUID registrationClusterId;

    @Column(name = "is_staff", nullable = false)
    private boolean staff;

    @Column(name = "restricted_processing", nullable = false)
    private boolean restrictedProcessing;

    /**
     * Coarse to five minutes.
     *
     * <p>An exact value would mean a row write on every request, which is a large amount of write
     * amplification for a field nobody reads to the second.
     */
    @Column(name = "last_active_at")
    private Instant lastActiveAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected UserEntity() {
        // JPA
    }

    private UserEntity(UUID id, String handle, String handleNormalized, String displayName,
                       LocalDate birthDate, NexoraPrincipal.AgeBand ageBand,
                       String region, String countryCode, String locale, String timezone,
                       Instant now) {
        this.id = id;
        this.handle = handle;
        this.handleNormalized = handleNormalized;
        this.displayName = displayName;
        this.birthDate = birthDate;
        this.ageBand = ageBand;
        this.region = region;
        // Nullable, and stays null when the account supplied nothing. The column has been here since V1002
        // with no writer, which made both geo-restriction enforcement and country-targeted feature flags
        // inert; see CountryRegions.
        this.countryCode = countryCode;
        this.locale = locale;
        this.timezone = timezone;
        this.state = NexoraPrincipal.AccountState.PENDING_VERIFICATION;
        this.createdAt = now;
        this.updatedAt = now;
    }

    /**
     * Creates a pending account.
     *
     * <p>Starts in {@code PENDING_VERIFICATION}: an unverified account can read but cannot perform
     * any reach-granting action, which is the first line against mass registration
     * ({@code THREAT_MODEL.md} T-14).
     */
    public static UserEntity register(UUID id,
                                      String handle,
                                      String displayName,
                                      LocalDate birthDate,
                                      String region,
                                      String countryCode,
                                      String locale,
                                      String timezone,
                                      Instant now) {
        return new UserEntity(
                id,
                handle,
                HandleNormaliser.skeleton(handle),
                displayName,
                birthDate,
                ageBandFor(birthDate, now),
                region,
                countryCode,
                locale,
                timezone,
                now);
    }

    /**
     * Derives the age band from the birth date.
     *
     * <p>Computed rather than stored-and-trusted so that a 17-year-old becomes an adult on the read
     * that follows their birthday, with no scheduled job to miss. The denormalised column exists only
     * so that queries can filter on it.
     */
    public static NexoraPrincipal.AgeBand ageBandFor(LocalDate birthDate, Instant at) {
        if (birthDate == null) {
            // Unknown age is treated as a minor: the protective direction.
            return NexoraPrincipal.AgeBand.MINOR_13_17;
        }
        int years = Period.between(birthDate, at.atZone(java.time.ZoneOffset.UTC).toLocalDate())
                .getYears();
        if (years < 13) {
            return NexoraPrincipal.AgeBand.MINOR_UNDER_13;
        }
        return years < 18
                ? NexoraPrincipal.AgeBand.MINOR_13_17
                : NexoraPrincipal.AgeBand.ADULT_18_PLUS;
    }

    // ------------------------------------------------------------------ transitions

    /** Verification complete: the account becomes fully usable. */
    public void activate(Instant now) {
        if (state == NexoraPrincipal.AccountState.PENDING_VERIFICATION) {
            this.state = NexoraPrincipal.AccountState.ACTIVE;
            this.updatedAt = now;
        }
    }

    public void changeState(NexoraPrincipal.AccountState newState, Instant now) {
        this.state = newState;
        this.updatedAt = now;
    }

    public void changeHandle(String newHandle, Instant now) {
        this.handle = newHandle;
        this.handleNormalized = HandleNormaliser.skeleton(newHandle);
        this.updatedAt = now;
    }

    public void changeDisplayName(String newDisplayName, Instant now) {
        this.displayName = newDisplayName;
        this.updatedAt = now;
    }

    /**
     * Changes the language and/or timezone. Null leaves a value alone.
     *
     * <p>Deliberately not the country or the region: those decide the account's privacy profile, and letting a
     * setting move somebody out of the strictest defaults is the opt-out {@code CountryRegions} exists to close.
     */
    public void changeLocalePreferences(String newLocale, String newTimezone, Instant now) {
        if (newLocale != null) {
            this.locale = newLocale;
        }
        if (newTimezone != null) {
            this.timezone = newTimezone;
        }
        this.updatedAt = now;
    }

    /**
     * Changes the reading-language preferences. Null leaves a value alone; an empty list clears the languages.
     *
     * @param languages already normalised by {@code ContentLanguages.normalise}
     */
    public void changeContentLanguagePreferences(java.util.List<String> languages, Boolean translate, Instant now) {
        if (languages != null) {
            this.contentLanguages = languages.isEmpty() ? null : String.join(",", languages);
        }
        if (translate != null) {
            this.translateAutomatically = translate;
        }
        this.updatedAt = now;
    }

    /** Most preferred first; empty for no preference. */
    public java.util.List<String> getContentLanguages() {
        if (contentLanguages == null || contentLanguages.isBlank()) {
            return java.util.List.of();
        }
        return java.util.List.of(contentLanguages.split(","));
    }

    public boolean isTranslateAutomatically() {
        return translateAutomatically;
    }

    public void promoteAccountType(String newType, Instant now) {
        this.accountType = newType;
        this.updatedAt = now;
    }

    /**
     * Records activity, bucketed to five minutes.
     *
     * @return true when the value changed and the row needs saving
     */
    public boolean touchActivity(Instant now) {
        if (lastActiveAt != null && lastActiveAt.plusSeconds(300).isAfter(now)) {
            return false;
        }
        this.lastActiveAt = now;
        return true;
    }

    /** Re-evaluates the band. Only ever tightens automatically; loosening is a user choice. */
    public void refreshAgeBand(Instant now) {
        NexoraPrincipal.AgeBand recomputed = ageBandFor(birthDate, now);
        if (recomputed != ageBand) {
            this.ageBand = recomputed;
            this.updatedAt = now;
        }
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public String getHandle() {
        return handle;
    }

    public String getHandleNormalized() {
        return handleNormalized;
    }

    public String getDisplayName() {
        return displayName;
    }

    public NexoraPrincipal.AccountState getState() {
        return state;
    }

    public String getAccountType() {
        return accountType;
    }

    public LocalDate getBirthDate() {
        return birthDate;
    }

    public NexoraPrincipal.AgeBand getAgeBand() {
        return ageBand;
    }

    public String getRegion() {
        return region;
    }

    public String getCountryCode() {
        return countryCode;
    }

    public String getLocale() {
        return locale;
    }

    public String getTimezone() {
        return timezone;
    }

    public UUID getRegistrationClusterId() {
        return registrationClusterId;
    }

    public void setRegistrationClusterId(UUID registrationClusterId) {
        this.registrationClusterId = registrationClusterId;
    }

    public boolean isStaff() {
        return staff;
    }

    public void markStaff() {
        this.staff = true;
    }

    public boolean isRestrictedProcessing() {
        return restrictedProcessing;
    }

    public Instant getLastActiveAt() {
        return lastActiveAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** True when the account is visible to other users at all. */
    public boolean isDiscoverable() {
        return state.isDiscoverable();
    }

    /** Never prints the birth date or the display name — this can reach a log line. */
    @Override
    public String toString() {
        return "UserEntity[id=%s, handle=%s, state=%s]".formatted(id, handle, state);
    }
}
