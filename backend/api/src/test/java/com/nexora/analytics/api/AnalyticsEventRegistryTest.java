package com.nexora.analytics.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The registry's own invariants, plus the cross-language parity check
 * {@code EVENT_SCHEMA.md} §7 calls {@code EventRegistryParityTest}.
 */
class AnalyticsEventRegistryTest {

    @Nested
    @DisplayName("wire names")
    class WireNames {

        @Test
        @DisplayName("fit the column and are snake_case")
        void fitTheColumn() {
            for (AnalyticsEventName name : AnalyticsEventName.values()) {
                assertThat(name.wireName().length())
                        .as("%s must fit analytics_event.name, which is varchar(%d)",
                                name, AnalyticsEventName.MAX_WIRE_LENGTH)
                        .isLessThanOrEqualTo(AnalyticsEventName.MAX_WIRE_LENGTH);
                assertThat(name.wireName())
                        .as("%s must be snake_case on the wire", name)
                        .matches("[a-z0-9]+(_[a-z0-9]+)*");
            }
        }

        @Test
        @DisplayName("are unique")
        void areUnique() {
            assertThat(AnalyticsEventName.allWireNames())
                    .hasSameSizeAs(AnalyticsEventName.values());
        }

        @Test
        @DisplayName("are looked up case-sensitively")
        void lookupIsCaseSensitive() {
            assertThat(AnalyticsEventName.fromWireName("post_created")).isPresent();
            // Accepting a second spelling would mean `group by name` returns two rows for one event.
            assertThat(AnalyticsEventName.fromWireName("Post_Created")).isEmpty();
            assertThat(AnalyticsEventName.fromWireName("POST_CREATED")).isEmpty();
        }

        @Test
        @DisplayName("an unregistered name is not resolvable")
        void unknownNameIsRejected() {
            assertThat(AnalyticsEventName.fromWireName("blue_button_tapped")).isEmpty();
            assertThat(AnalyticsEventName.fromWireName("")).isEmpty();
            assertThat(AnalyticsEventName.fromWireName(null)).isEmpty();
        }
    }

    @Nested
    @DisplayName("consent buckets")
    class Buckets {

        @Test
        @DisplayName("the authentication and safety funnel is strictly necessary")
        void funnelIsNecessary() {
            // These are the events that fire before a session exists or that record a safety action. If
            // any became consent-gated, we would lose the ability to measure why signups fail in exactly
            // the regions where consent is hardest to obtain.
            List<AnalyticsEventName> necessary = List.of(
                    AnalyticsEventName.APP_OPENED,
                    AnalyticsEventName.REGISTRATION_STARTED,
                    AnalyticsEventName.REGISTRATION_COMPLETED,
                    AnalyticsEventName.LOGIN_FAILED,
                    AnalyticsEventName.ERROR_SHOWN,
                    AnalyticsEventName.FORCED_UPDATE_SHOWN,
                    AnalyticsEventName.USER_BLOCKED,
                    AnalyticsEventName.REPORT_SUBMITTED);

            assertThat(necessary)
                    .allSatisfy(name -> assertThat(name.requiresConsent())
                            .as("%s must fire pre-consent", name)
                            .isFalse());
        }

        @Test
        @DisplayName("everything about what somebody looked at is gated")
        void engagementIsGated() {
            List<AnalyticsEventName> gated = List.of(
                    AnalyticsEventName.SCREEN_VIEWED,
                    AnalyticsEventName.FEED_IMPRESSION,
                    AnalyticsEventName.POST_IMPRESSION,
                    AnalyticsEventName.POST_OPENED,
                    AnalyticsEventName.PROFILE_VIEWED,
                    AnalyticsEventName.STORY_VIEWED,
                    AnalyticsEventName.MESSAGE_SENT,
                    AnalyticsEventName.SEARCH_PERFORMED);

            assertThat(gated)
                    .allSatisfy(name -> assertThat(name.requiresConsent())
                            .as("%s is behavioural and must be gated", name)
                            .isTrue());
        }

        @Test
        @DisplayName("a block is necessary but a mute is not")
        void blockAndMuteDiffer() {
            // A fine line, and the one the document draws: a block is a safety action whose rate is a
            // counter-metric we must always have; a mute is a preference.
            assertThat(AnalyticsEventName.USER_BLOCKED.requiresConsent()).isFalse();
            assertThat(AnalyticsEventName.USER_MUTED.requiresConsent()).isTrue();
        }

        @Test
        @DisplayName("the strictly-necessary set stays a minority")
        void necessarySetIsBounded() {
            long necessary = List.of(AnalyticsEventName.values()).stream()
                    .filter(name -> !name.requiresConsent())
                    .count();

            // PRIVACY_MODEL.md §8.1: "the list does not grow by convenience". A hard number would break on
            // every legitimate addition; a share catches the drift this is actually guarding against,
            // which is events being classified as necessary to avoid having to gate them.
            assertThat(necessary)
                    .as("necessary events must remain a minority of the registry")
                    .isLessThan(AnalyticsEventName.values().length / 2);
        }
    }

    // ------------------------------------------------------------------ parity

    @Nested
    @DisplayName("parity with the TypeScript catalogue")
    class Parity {

        /**
         * Every name the TypeScript client can emit must be resolvable by the server.
         *
         * <h2>Why the check is one-directional</h2>
         * The server registry is deliberately a superset. It carries the full catalogue from
         * {@code EVENT_SCHEMA.md} §3, while {@code packages/analytics-events} types a curated subset — and
         * the Dart client in {@code apps/mobile} will carry a different subset again. Requiring equality
         * would fail for a name no current client happens to use yet, which is not a defect.
         *
         * <p>The direction that <em>is</em> a defect is a client able to emit a name the server rejects:
         * those events are dropped as {@code unregistered_event} and the data is lost silently, on a path
         * whose whole design is that clients must never be blocked. That is what this asserts.
         */
        @Test
        @DisplayName("every client-emittable name is registered on the server")
        void clientNamesAreASubsetOfTheRegistry() throws IOException {
            Path catalogue = repositoryRoot().resolve("packages/analytics-events/src/index.ts");
            assertThat(catalogue)
                    .as("the TypeScript catalogue is the other half of this contract")
                    .exists();

            Set<String> clientNames = parseClientEventNames(Files.readString(catalogue));
            assertThat(clientNames)
                    .as("the parser found nothing, so this test would pass vacuously")
                    .isNotEmpty();

            Set<String> serverNames = AnalyticsEventName.allWireNames();
            List<String> missing = new ArrayList<>(clientNames);
            missing.removeAll(serverNames);

            assertThat(missing)
                    .as("these names can be emitted by packages/analytics-events but would be refused "
                            + "as unregistered_event, losing the data silently")
                    .isEmpty();
        }

        /**
         * Extracts the names from {@code ANALYTICS_EVENT_NAMES}.
         *
         * <p>Reads the runtime array rather than the type union: the array is what a client can actually
         * iterate and send, and parsing a discriminated union out of TypeScript with a regex would be a
         * far more fragile thing to depend on.
         */
        private Set<String> parseClientEventNames(String source) {
            int start = source.indexOf("ANALYTICS_EVENT_NAMES");
            assertThat(start).as("ANALYTICS_EVENT_NAMES not found in the catalogue").isNotNegative();
            int open = source.indexOf('[', start);
            int close = source.indexOf(']', open);
            assertThat(close).as("unterminated ANALYTICS_EVENT_NAMES array").isNotNegative();

            Matcher matcher = Pattern.compile("'([a-z0-9_]+)'")
                    .matcher(source.substring(open, close));
            Set<String> names = new HashSet<>();
            while (matcher.find()) {
                names.add(matcher.group(1).toLowerCase(Locale.ROOT));
            }
            return names;
        }

        /** Walks up from the module directory to the workspace root. */
        private Path repositoryRoot() {
            Path candidate = Path.of("").toAbsolutePath();
            for (int depth = 0; depth < 8 && candidate != null; depth++) {
                if (Files.exists(candidate.resolve("pnpm-workspace.yaml"))) {
                    return candidate;
                }
                candidate = candidate.getParent();
            }
            throw new IllegalStateException(
                    "Could not locate the repository root (no pnpm-workspace.yaml above "
                            + Path.of("").toAbsolutePath() + ")");
        }
    }

    @Nested
    @DisplayName("MINOR_13_17 eligibility")
    class MinorEligibilityFlags {

        @Test
        @DisplayName("every strictly-necessary event is collectable from a 13-17 account")
        void necessaryIsAlwaysCollectable() {
            for (AnalyticsEventName name : AnalyticsEventName.values()) {
                if (!name.requiresConsent()) {
                    assertThat(name.collectableFromMinor13To17()).as(name.wireName()).isTrue();
                    assertThat(name.minorEligibility()).as(name.wireName()).isEqualTo(MinorEligibility.ADULTS_ONLY);
                }
            }
        }

        @Test
        @DisplayName("no personalisation input is in the subset")
        void personalisationInputsAreExcluded() {
            for (AnalyticsEventName name : List.of(AnalyticsEventName.FEED_IMPRESSION,
                    AnalyticsEventName.POST_IMPRESSION, AnalyticsEventName.POST_OPENED,
                    AnalyticsEventName.REACTION_ADDED, AnalyticsEventName.PROFILE_VIEWED,
                    AnalyticsEventName.FOLLOW_CREATED, AnalyticsEventName.SUGGESTION_ACCEPTED,
                    AnalyticsEventName.VIDEO_COMPLETED, AnalyticsEventName.STORY_VIEWED,
                    AnalyticsEventName.SEARCH_PERFORMED, AnalyticsEventName.NOTIFICATION_OPENED,
                    AnalyticsEventName.MEDIA_VIEWED, AnalyticsEventName.SCREEN_VIEWED)) {
                assertThat(name.collectableFromMinor13To17()).as(name.wireName()).isFalse();
            }
        }

        @Test
        @DisplayName("the subset matches EVENT_SCHEMA.md §4.1 exactly")
        void matchesTheDocument() throws IOException {
            Path doc = repositoryRoot().resolve("docs/analytics/EVENT_SCHEMA.md");
            String text = Files.readString(doc);
            int open = text.indexOf("<!-- BEGIN MINOR_13_17 R SUBSET -->");
            int close = text.indexOf("<!-- END MINOR_13_17 R SUBSET -->");
            assertThat(open).as("§4.1 start marker").isNotNegative();
            assertThat(close).as("§4.1 end marker").isGreaterThan(open);

            Set<String> documented = new HashSet<>();
            Matcher matcher = Pattern.compile("`([a-z0-9_]+)`").matcher(text.substring(open, close));
            while (matcher.find()) {
                documented.add(matcher.group(1));
            }

            Set<String> declared = new HashSet<>();
            for (AnalyticsEventName name : AnalyticsEventName.values()) {
                if (name.requiresConsent() && name.collectableFromMinor13To17()) {
                    declared.add(name.wireName());
                }
            }
            assertThat(declared).isEqualTo(documented);
        }

        private Path repositoryRoot() {
            Path candidate = Path.of("").toAbsolutePath();
            for (int depth = 0; depth < 8 && candidate != null; depth++) {
                if (Files.exists(candidate.resolve("pnpm-workspace.yaml"))) {
                    return candidate;
                }
                candidate = candidate.getParent();
            }
            throw new IllegalStateException("Could not locate the repository root");
        }
    }
}
