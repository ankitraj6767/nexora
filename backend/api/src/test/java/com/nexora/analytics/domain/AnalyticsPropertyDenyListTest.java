package com.nexora.analytics.domain;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The test named by {@code analytics_event.properties}' own column comment and by
 * {@code EVENT_SCHEMA.md} §1.1.
 *
 * <p>Both said "Enforced by AnalyticsPropertyDenyListTest" while neither the test nor the deny-list
 * existed. The schema described a privacy control convincingly enough that nobody checked whether it was
 * there — the same failure as {@code TimelinePruneWorker}, and the reason this file leads with the point.
 */
class AnalyticsPropertyDenyListTest {

    private final PropertyDenyList denyList = new PropertyDenyList(new SimpleMeterRegistry());

    private Optional<String> check(Map<String, Object> properties) {
        return denyList.firstViolation(Map.of(), properties);
    }

    // ------------------------------------------------------------------ names

    @Nested
    @DisplayName("refused property names")
    class Names {

        @ParameterizedTest
        @ValueSource(strings = {
                "body", "bodyText", "body_text", "BODY-TEXT", "messageBodyPreview",
                "text", "caption", "bio", "commentText", "transcript",
                "query", "queryText", "searchTerm", "keyword",
                "email", "emailAddress", "phone", "phoneNumber", "e164", "contactEmail",
                "handle", "username", "displayName", "fullName",
                "ipAddress", "userAgent", "latitude", "longitude", "coordinates", "geoPoint",
                "url", "mediaUrl", "signedUrl", "downloadUrl", "href",
                "password", "token", "accessToken", "secret", "cookie", "otp", "pin"})
        @DisplayName("are refused whatever the value")
        void deniedNames(String name) {
            // The value is deliberately innocuous. A name check that only fired on suspicious values
            // would miss the case this exists for: a developer adding a useful-looking field whose test
            // fixture happens to be short.
            assertThat(check(Map.of(name, "abc")))
                    .as("%s carries or can carry personal data", name)
                    .isPresent();
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "bodyLength", "queryLength", "textLength", "queryLanguage",
                "failureCode", "errorCode", "code", "reasonCode",
                "postId", "commentId", "mediaId", "targetUserId", "sessionId", "correlationId",
                "deepLink", "hasAltText", "linkCount"})
        @DisplayName("derived counts and enumerations are permitted")
        void allowedNames(String name) {
            // The whole design of the schema is that the length, the language and the count survive while
            // the content does not. If the allow-list broke, the registry's own properties would start
            // being refused and the events would silently stop arriving.
            assertThat(check(Map.of(name, 42)))
                    .as("%s is a derived value, not content", name)
                    .isEmpty();
        }

        @Test
        @DisplayName("the allow-list is matched exactly, not as a substring")
        void allowListDoesNotLeak() {
            assertThat(check(Map.of("bodyLength", 12))).isEmpty();
            assertThat(check(Map.of("bodyLengthPreviewText", "x")))
                    .as("a name merely containing an allowed name must not inherit its permission")
                    .isPresent();
        }
    }

    // ------------------------------------------------------------------ value shapes

    @Nested
    @DisplayName("refused value shapes")
    class Shapes {

        @Test
        @DisplayName("an email inside an innocently named property is caught")
        void emailInAllowedName() {
            // The case a name check cannot see. `failureCode` is a legitimate registry property and its
            // value arrives from a client we do not control.
            Optional<String> violation = check(Map.of("failureCode", "duplicate: alice@example.com"));

            assertThat(violation).isPresent();
            assertThat(violation.get()).contains("email");
        }

        @Test
        @DisplayName("the reason never contains the offending value")
        void reasonDoesNotEchoTheValue() {
            // A deny-list that reports what it caught copies the personal data into the log, which has a
            // different retention, a wider readership and no deletion path tied to the account.
            Optional<String> violation = check(Map.of("failureCode", "alice@example.com"));

            assertThat(violation).isPresent();
            assertThat(violation.get())
                    .doesNotContain("alice")
                    .doesNotContain("example.com")
                    .contains("properties.failureCode");
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "https://cdn.example.com/a.jpg?sig=abc",
                "s3://nexora-media/original/1.bin",
                "192.168.1.44",
                "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
                "+91 98765 43210",
                "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1g"})
        @DisplayName("URLs, addresses, phone numbers and tokens are caught")
        void deniedShapes(String value) {
            assertThat(check(Map.of("code", value))).isPresent();
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "IMAGE", "FRIENDS", "HOME", "01998f40-9c31-7a02-bb14-77de91c4a501",
                "en-IN", "cellular", "mid", "1.4.0", "12:30", "MEDIA_REJECTED"})
        @DisplayName("identifiers and enumerations are permitted")
        void allowedShapes(String value) {
            assertThat(check(Map.of("code", value)))
                    .as("%s is exactly the kind of value the registry is made of", value)
                    .isEmpty();
        }

        @Test
        @DisplayName("a wall-clock time is not mistaken for an IPv6 address")
        void timeIsNotAnAddress() {
            // The IPv6 pattern requires three hextet groups for this reason. A two-group pattern would
            // refuse every duration formatted as mm:ss, which is a property the video events carry.
            assertThat(check(Map.of("code", "12:30"))).isEmpty();
        }

        @Test
        @DisplayName("an identifier is not mistaken for a phone number")
        void numericIdIsNotAPhoneNumber() {
            assertThat(check(Map.of("position", 1234567))).isEmpty();
            assertThat(check(Map.of("dwellMs", 45_000))).isEmpty();
        }

        @Test
        @DisplayName("an over-long value is refused by length")
        void freeTextIsRefusedByLength() {
            // The check the shape patterns cannot make. A sentence somebody typed contains no address, no
            // URL and no phone number, and §1.1 forbids it regardless.
            String sentence = "x".repeat(200);

            Optional<String> violation = check(Map.of("code", sentence));

            assertThat(violation).isPresent();
            assertThat(violation.get()).contains("free text").contains("200 characters");
        }

        @Test
        @DisplayName("prose short enough to pass the length check is refused by word count")
        void shortProseIsRefusedByWordCount() {
            // This case is why the word-count rule exists. The original fixture for the test above was
            // exactly 120 characters — one under the ceiling — and sailed through, which showed that a
            // length ceiling alone lets a whole sentence past. Nothing in the registry contains
            // whitespace, so word count is the sharper signal.
            String sentence = "I do not think this belongs in an analytics property";
            assertThat(sentence.length()).isLessThan(120);

            Optional<String> violation = check(Map.of("code", sentence));

            assertThat(violation).isPresent();
            assertThat(violation.get()).contains("free text");
            assertThat(violation.get())
                    .as("reports the shape, never the sentence")
                    .doesNotContain("belongs in an analytics");
        }

        @Test
        @DisplayName("a short multi-word enumeration label still passes")
        void shortLabelsSurvive() {
            assertThat(check(Map.of("reasonCode", "not interested"))).isEmpty();
        }
    }

    // ------------------------------------------------------------------ traversal

    @Nested
    @DisplayName("traversal")
    class Traversal {

        @Test
        @DisplayName("nested maps are walked, so a denied name cannot hide one level down")
        void nestedMapsAreWalked() {
            assertThat(check(Map.of("outer", Map.of("email", "a@b.co")))).isPresent();
        }

        @Test
        @DisplayName("values inside lists are checked")
        void listsAreWalked() {
            assertThat(check(Map.of("codes", List.of("OK", "someone@example.com")))).isPresent();
        }

        @Test
        @DisplayName("legitimate nesting is permitted")
        void screenContextIsPermitted() {
            assertThat(denyList.firstViolation(
                    Map.of("screen", Map.of("width", 1080, "height", 2400, "density", 2.75),
                            "platform", "android", "appVersion", "1.4.0"),
                    Map.of("postId", "01998f40-9c31-7a02-bb14-77de91c4a501", "mediaCount", 2)))
                    .isEmpty();
        }

        @Test
        @DisplayName("excessive nesting is refused rather than walked")
        void deepNestingIsRefused() {
            // "We stopped checking below depth N" is a hole somebody can aim at, so the payload is
            // refused instead of partially inspected.
            Map<String, Object> deep = Map.of("a", Map.of("b", Map.of("c",
                    Map.of("d", Map.of("e", Map.of("f", "someone@example.com"))))));

            assertThat(check(deep)).isPresent();
        }

        @Test
        @DisplayName("the context map is checked as well as properties")
        void contextIsChecked() {
            assertThat(denyList.firstViolation(Map.of("ipAddress", "10.0.0.1"), Map.of()))
                    .isPresent();
        }
    }

    // ------------------------------------------------------------------ the list itself

    @Test
    @DisplayName("the deny-list has not silently shrunk")
    void denyListCoversEveryCategoryFromTheDocument() {
        List<String> fragments = PropertyDenyList.deniedNameFragments();

        // Each of these is a category named in EVENT_SCHEMA.md §1.1. Asserting the fragments exist means
        // deleting one to make a test pass fails here instead.
        assertThat(fragments).contains(
                "body", "text", "email", "phone", "handle", "url", "query",
                "latitude", "longitude", "ipaddress", "password", "token");
    }
}
