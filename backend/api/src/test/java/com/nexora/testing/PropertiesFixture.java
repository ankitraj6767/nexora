package com.nexora.testing;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.config.SecretString;

import java.time.Duration;
import java.time.Instant;
import java.util.List;

/**
 * A complete, valid {@link NexoraProperties} for unit tests.
 *
 * <h2>Why a fixture and not a Spring context</h2>
 * The classes these tests exercise — the ranker, the password policy, the triage scorer — are pure functions
 * of their configuration. Booting a context to hand them a properties record would turn a two-millisecond
 * test into a two-second one and would couple the fastest tests in the suite to the slowest thing in the
 * build. So the record is constructed directly.
 *
 * <h2>The values match {@code application.yml}</h2>
 * Deliberately, and it matters more than it looks. A test that invented its own weights would pass while the
 * shipped configuration produced a different ordering, which is the failure a ranking test exists to catch.
 * Where a test needs a different value it overrides it explicitly — see {@link #withFeedWeights} — so the
 * deviation is visible in the test rather than hidden in a fixture.
 *
 * <p>This class also does one thing no test asserts directly: it will not compile if a component is added to
 * {@link NexoraProperties} without being considered here. That is the intended pressure. A new configuration
 * section is a decision, and a fixture that silently defaulted it would let a setting ship with no test
 * anywhere having chosen a value for it.
 */
public final class PropertiesFixture {

    private PropertiesFixture() {
    }

    /** The weights from {@code application.yml}, version 1. */
    public static NexoraProperties.FeedWeights feedWeights() {
        return new NexoraProperties.FeedWeights(
                1,
                1.0,    // freshness
                1.2,    // relationshipStrength
                0.8,    // engagementQuality
                0.7,    // userInterest
                0.6,    // conversationProbability
                0.4,    // contentQuality
                2.0,    // spamPenalty
                0.9,    // repetitionPenalty
                3.0,    // safetyPenalty
                Duration.ofHours(8));
    }

    public static NexoraProperties.Feed feed() {
        return feed(feedWeights());
    }

    public static NexoraProperties.Feed feed(NexoraProperties.FeedWeights weights) {
        return new NexoraProperties.Feed(
                10_000,                 // fanoutThreshold
                800,                    // timelineMaxEntriesPerUser
                1_000,                  // fanoutBatchSize
                200,                    // pullAuthorLimit
                50,                     // backfillPostsOnFollow
                Duration.ofMinutes(3),  // cacheTtl
                Duration.ofDays(7),     // seenMarkerRetention
                70,                     // minFollowedSharePercent
                weights);
    }

    public static NexoraProperties.Limits limits() {
        return new NexoraProperties.Limits(
                5_000, 2_000, 4_000, 500, 50, 1_000,
                10, 4, 6,
                20, 100,
                Duration.ofMinutes(15),
                Duration.ofMinutes(15),
                Duration.ofHours(1),
                Duration.ofHours(24),
                8L * 1024 * 1024,
                512L * 1024 * 1024,
                600,
                2L * 1024 * 1024 * 1024,
                List.of("image/jpeg", "image/png", "image/webp"),
                List.of("video/mp4"));
    }

    /** Everything, with the shipped defaults. */
    public static NexoraProperties defaults() {
        return withFeedWeights(feedWeights());
    }

    /**
     * Everything, with one weight set substituted.
     *
     * <p>Used by tests that need to isolate a single term — setting every other weight to zero is the only way
     * to assert that one term behaves as documented, because the composite score is otherwise a sum of nine
     * things.
     */
    public static NexoraProperties withFeedWeights(NexoraProperties.FeedWeights weights) {
        return new NexoraProperties(
                NexoraProperties.Env.TEST,
                new NexoraProperties.Branding(
                        "Nexora", "Nexora Test Ltd", "support@nexora.test",
                        "http://localhost:3000", "http://localhost:3200", "http://localhost:8080"),
                new NexoraProperties.Jwt(
                        "HS256",
                        SecretString.of("unit_test_only_secret_value_at_least_32_bytes"),
                        null, null,
                        "nexora-test", "nexora-test-audience",
                        Duration.ofMinutes(15), Duration.ofDays(30),
                        Duration.ofSeconds(10), Duration.ofSeconds(30), Duration.ofMinutes(5)),
                new NexoraProperties.Password(19_456, 2, 1, 16, 32, 10, 128),
                new NexoraProperties.Storage(
                        "s3", "http://localhost:9000", "ap-south-1",
                        "nexora-uploads", "nexora-media", "nexora-exports",
                        true, "http://localhost:9000",
                        Duration.ofMinutes(15), Duration.ofMinutes(5), Duration.ofHours(1),
                        null),
                feed(weights),
                limits(),
                new NexoraProperties.Cursor(
                        SecretString.of("unit_test_only_cursor_signing_key_32_bytes"),
                        SecretString.empty(),
                        Duration.ofHours(1)),
                new NexoraProperties.Secrets(
                        SecretString.of("unit_test_only_contact_lookup_pepper_32b"),
                        SecretString.of("unit_test_only_pseudonymisation_key_32b"),
                        SecretString.of("dW5pdF90ZXN0X29ubHlfZGVrXzMyX2J5dGVzX3g="),
                        SecretString.of("unit_test_only_analytics_salt_32_bytes__")),
                new NexoraProperties.Providers(
                        "log", "log", "noop", "noop", "postgres", "inprocess", false, false),
                new NexoraProperties.Webauthn(
                        "localhost", "Nexora", List.of("http://localhost:3000"),
                        Duration.ofSeconds(120), true),
                new NexoraProperties.Realtime(
                        Duration.ofSeconds(5), 5, 20, 100, 32_768, 20,
                        Duration.ofSeconds(30), Duration.ofSeconds(60)),
                new NexoraProperties.Bootstrap(false, null, SecretString.empty()));
    }

    /** A fixed instant, so every time-dependent assertion is reproducible. */
    public static Instant fixedNow() {
        return Instant.parse("2026-03-15T12:00:00Z");
    }
}
