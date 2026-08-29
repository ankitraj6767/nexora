package com.nexora.platform.config;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

import java.time.Duration;
import java.util.List;

/**
 * All Nexora configuration, in one place, validated at startup.
 *
 * <p>Bound from {@code nexora.*}. Every key here has a matching entry in {@code .env.example} —
 * {@code scripts/verify.sh} diffs the two and fails CI when they drift, which is what makes
 * {@code .env.example} a contract rather than a stale comment.
 *
 * <p>Nothing here is read directly by domain code. Modules receive the narrow properties record they
 * need, so a change to an unrelated setting cannot force a module to recompile.
 */
@ConfigurationProperties(prefix = "nexora")
@Validated
public record NexoraProperties(
        @NotNull Env env,
        @NotNull Branding branding,
        @NotNull Jwt jwt,
        @NotNull Password password,
        @NotNull Storage storage,
        @NotNull Feed feed,
        @NotNull Limits limits,
        @NotNull Cursor cursor,
        @NotNull Secrets secrets,
        @NotNull Providers providers,
        @NotNull Webauthn webauthn,
        @NotNull Bootstrap bootstrap
) {

    public enum Env {
        LOCAL, TEST, STAGING, PRODUCTION;

        public boolean isProductionLike() {
            return this == STAGING || this == PRODUCTION;
        }
    }

    /**
     * Branding lives in configuration so that replacing it is a deployment change, not a code change
     * (brief §2). Nothing in the codebase may hardcode the product name.
     */
    public record Branding(
            @NotBlank String productName,
            @NotBlank String legalName,
            @NotBlank String supportEmail,
            @NotBlank String webBaseUrl,
            @NotBlank String adminBaseUrl,
            @NotBlank String apiBaseUrl
    ) {
    }

    public record Jwt(
            @NotBlank String algorithm,
            @NotNull SecretString secret,
            String privateKeyPem,
            String publicKeyPem,
            @NotBlank String issuer,
            @NotBlank String audience,
            @NotNull Duration accessTokenTtl,
            @NotNull Duration refreshTokenTtl,
            @NotNull Duration refreshReuseLeeway,
            @NotNull Duration principalCacheTtl,
            @NotNull Duration stepUpWindow
    ) {
        public boolean isHmac() {
            return algorithm.startsWith("HS");
        }
    }

    /**
     * Argon2id parameters. Defaults follow the OWASP recommendation (m=19456 KiB, t=2, p=1) and are
     * re-tuned annually against a 100 ms target on production hardware. Each hash stores the
     * parameters that produced it, so a change allows rehash-on-login rather than a migration.
     */
    public record Password(
            @Min(8192) @Max(1048576) int memoryKib,
            @Min(1) @Max(10) int iterations,
            @Min(1) @Max(16) int parallelism,
            @Min(8) int saltLength,
            @Min(16) int hashLength,
            @Min(8) int minLength,
            @Min(16) int maxLength
    ) {
    }

    public record Storage(
            @NotBlank String provider,
            String endpoint,
            @NotBlank String region,
            @NotBlank String uploadsBucket,
            @NotBlank String mediaBucket,
            String exportsBucket,
            boolean pathStyleAccess,
            @NotBlank String cdnBaseUrl,
            @NotNull Duration signedUploadTtl,
            @NotNull Duration signedReadTtlPrivate,
            @NotNull Duration signedReadTtlPublic,
            String localBasePath
    ) {
    }

    /**
     * Feed behaviour. The fan-out threshold is configuration rather than code precisely so it can be
     * tuned under load without a deploy ({@code adr/0005}).
     */
    public record Feed(
            @Min(100) int fanoutThreshold,
            @Min(50) int timelineMaxEntriesPerUser,
            @Min(1) int fanoutBatchSize,
            @Min(1) int pullAuthorLimit,
            @Min(1) int backfillPostsOnFollow,
            @NotNull Duration cacheTtl,
            @Min(0) @Max(100) int minFollowedSharePercent,
            @NotNull FeedWeights weights
    ) {
    }

    /** Ranking weights. Versioned so a metric change can be attributed to a weight set. */
    public record FeedWeights(
            int version,
            double freshness,
            double relationshipStrength,
            double engagementQuality,
            double userInterest,
            double conversationProbability,
            double contentQuality,
            double spamPenalty,
            double repetitionPenalty,
            double safetyPenalty,
            @NotNull Duration freshnessHalfLife
    ) {
    }

    /** Product limits, surfaced to clients via {@code GET /api/v1/meta/config}. */
    public record Limits(
            @Min(1) int postBodyMaxChars,
            @Min(1) int commentBodyMaxChars,
            @Min(1) int messageBodyMaxChars,
            @Min(1) int bioMaxChars,
            @Min(1) int displayNameMaxChars,
            @Min(1) int altTextMaxChars,
            @Min(1) int mediaPerPostMax,
            @Min(1) int pollOptionsMax,
            @Min(1) int commentMaxDepth,
            @Min(1) int pageSizeDefault,
            @Min(1) @Max(100) int pageSizeMax,
            @NotNull Duration postEditWindow,
            @NotNull Duration commentEditWindow,
            @NotNull Duration messageDeleteWindow,
            @NotNull Duration storyDuration,
            long maxImageBytes,
            long maxVideoBytes,
            @Min(1) int maxVideoSeconds,
            @NotNull List<String> allowedImageTypes,
            @NotNull List<String> allowedVideoTypes
    ) {
    }

    public record Cursor(
            @NotNull SecretString signingKey,
            SecretString previousSigningKey,
            @NotNull Duration ttl
    ) {
    }

    /**
     * Long-lived keys that are <b>not</b> rotatable without a data migration.
     *
     * <p>Kept apart from {@link Jwt} and {@link Cursor} for exactly that reason. A JWT key can be
     * rotated at will — the worst case is that everyone signs in again. These cannot: changing
     * {@code contactLookupPepper} orphans every {@code lookup_hash} in {@code identity_email} and
     * {@code identity_phone}, and changing {@code pseudonymisationKey} severs every tombstone from the
     * pseudonymised records it explains. Separating them makes that difference visible in configuration
     * instead of discovered during an incident.
     *
     * @param contactLookupPepper keys {@code sha256}-style lookup hashes for contact discovery, so the
     *                            table cannot be reversed into an address book ({@code THREAT_MODEL.md}
     *                            T-16)
     * @param pseudonymisationKey derives {@code identity_user_tombstone.pseudonym_id}
     * @param dataEncryptionKey   encrypts at-rest secrets that must be recoverable, currently only TOTP
     *                            seeds. 32 bytes, base64
     */
    public record Secrets(
            @NotNull SecretString contactLookupPepper,
            @NotNull SecretString pseudonymisationKey,
            @NotNull SecretString dataEncryptionKey
    ) {
    }

    /**
     * External provider selection. Every one has a {@code log}/{@code noop} implementation so local
     * development and CI need no credentials, and so an unconfigured capability is honestly absent
     * rather than silently broken.
     */
    public record Providers(
            @NotBlank String mail,
            @NotBlank String sms,
            @NotBlank String push,
            @NotBlank String malwareScanner,
            @NotBlank String search,
            @NotBlank String eventsTransport,
            boolean googleOauthConfigured,
            boolean appleSignInConfigured
    ) {
        // No webauthnConfigured here on purpose. It used to live in this record as a hand-set boolean,
        // which made it a second source of truth that could disagree with whether an RP id and origin
        // were actually present — and a `true` there with no rp-id would advertise passkeys to clients
        // and then fail every ceremony. Ask Webauthn#configured() instead; it reads the settings the
        // ceremony genuinely needs.
    }

    /**
     * WebAuthn relying-party settings.
     *
     * <h2>Why these three values are not optional</h2>
     * {@code rpId} and {@code origins} are the anti-phishing property of WebAuthn, not configuration
     * detail. The authenticator scopes the credential to {@code rpId} and signs over the origin it saw;
     * the server refuses an assertion whose origin is not one it published. Get either wrong — a
     * wildcard origin, an {@code rpId} broader than the site — and the ceremony still succeeds while
     * the guarantee it exists to provide is gone. So there is no default: an unset value leaves the
     * capability {@linkplain #configured() off}, which is honest, rather than guessing {@code localhost}
     * and being silently wrong in production.
     *
     * @param rpId            the relying-party id: a registrable domain suffix of every origin below.
     *                        {@code localhost} for local development
     * @param rpName          shown by the platform's own passkey UI, so it must be the product name
     * @param origins         the exact origins permitted to run a ceremony, scheme and port included.
     *                        A list because web and admin are different origins against one RP
     * @param timeout         how long a client is told it may take. Advisory to the browser; the
     *                        server's own expiry on the challenge row is what actually binds
     * @param requireUserVerification whether an assertion must prove the *user* was verified (PIN or
     *                        biometric) rather than merely that the key was present. True, because the
     *                        roles gated on WebAuthn are gated on a second factor and possession alone
     *                        is not one
     */
    public record Webauthn(
            String rpId,
            String rpName,
            List<String> origins,
            @NotNull Duration timeout,
            boolean requireUserVerification
    ) {

        /**
         * Whether a ceremony can actually be run.
         *
         * <p>Derived rather than declared. Every surface that offers a passkey button asks this, so a
         * deployment without an RP id hides the button instead of showing one that fails.
         */
        public boolean configured() {
            return rpId != null && !rpId.isBlank()
                    && origins != null && !origins.isEmpty();
        }
    }

    /** Local/test-only bootstrap admin. Refused outright in staging and production. */
    public record Bootstrap(
            boolean adminEnabled,
            String adminEmail,
            SecretString adminPassword
    ) {
    }
}
