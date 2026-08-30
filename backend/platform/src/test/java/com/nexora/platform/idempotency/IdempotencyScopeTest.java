package com.nexora.platform.idempotency;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link IdempotencyScope}.
 *
 * <p>The assertions worth reading are in {@link Isolation}: they are the ones that stop one account being
 * served another account's stored response through a shared {@code Idempotency-Key}.
 */
class IdempotencyScopeTest {

    private static final UUID ALICE = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");
    private static final UUID BOB = UUID.fromString("018f5b7c-0000-7000-8000-00000000000b");
    private static final String KEY = "client-key-0001";

    @Nested
    @DisplayName("isolation")
    class Isolation {

        @Test
        @DisplayName("the same client key from two accounts addresses two different entries")
        void keysAreScopedByActor() {
            // Without this, two clients that both send "1" — or both derive a key from a local row id —
            // share an entry, and the second is served the first one's response. That is a disclosure of
            // another account's data through a request header.
            assertThat(new IdempotencyScope(ALICE, "POST /posts", KEY).storageKey())
                    .isNotEqualTo(new IdempotencyScope(BOB, "POST /posts", KEY).storageKey());
        }

        @Test
        @DisplayName("the same client key on two routes addresses two different entries")
        void keysAreScopedByRoute() {
            // Otherwise a POST /posts could be answered with the stored result of a POST /reports.
            assertThat(new IdempotencyScope(ALICE, "POST /posts", KEY).storageKey())
                    .isNotEqualTo(new IdempotencyScope(ALICE, "POST /reports", KEY).storageKey());
        }

        @Test
        @DisplayName("the ambiguous split a plain concatenation would collapse")
        void compositionIsUnambiguous() {
            // route="a", key="b:c" and route="a:b", key="c" join to the same string. Length-prefixing
            // before hashing makes them distinct, which matters because ':' is an allowed key character.
            IdempotencyScope first = new IdempotencyScope(ALICE, "a", "b:cxxxxxx");
            IdempotencyScope second = new IdempotencyScope(ALICE, "a:b", "cxxxxxxx");
            assertThat(first.storageKey()).isNotEqualTo(second.storageKey());
        }

        @Test
        void theRouteIsCaseInsensitiveButTheKeyIsNot() {
            // A route is ours and its casing is incidental. A client key is opaque data chosen by the
            // client, so folding its case would merge two keys the client considers distinct.
            assertThat(new IdempotencyScope(ALICE, "POST /posts", KEY).storageKey())
                    .isEqualTo(new IdempotencyScope(ALICE, "post /POSTS", KEY).storageKey());
            assertThat(new IdempotencyScope(ALICE, "POST /posts", "aaaaaaaaA").storageKey())
                    .isNotEqualTo(new IdempotencyScope(ALICE, "POST /posts", "aaaaaaaaa").storageKey());
        }

        @Test
        void theStorageKeyIsFixedLengthRegardlessOfInput() {
            // So a long route or a 128-character client key cannot decide how much of the Redis keyspace
            // one request occupies.
            String shortKey = new IdempotencyScope(ALICE, "a", KEY).storageKey();
            String longKey = new IdempotencyScope(ALICE, "b".repeat(400), "k".repeat(128)).storageKey();
            assertThat(shortKey).hasSameSizeAs(longKey);
        }

        @Test
        void theStorageKeyIsStable() {
            assertThat(new IdempotencyScope(ALICE, "POST /posts", KEY).storageKey())
                    .isEqualTo(new IdempotencyScope(ALICE, "POST /posts", KEY).storageKey());
        }
    }

    @Nested
    @DisplayName("key validation")
    class KeyValidation {

        @Test
        void anAnonymousActorIsRefused() {
            // There is no stable identity to scope an entry to, and scoping by IP would let everybody
            // behind one NAT read each other's stored responses.
            assertThatThrownBy(() -> new IdempotencyScope(null, "POST /posts", KEY))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("authenticated actor");
        }

        @ParameterizedTest
        @ValueSource(strings = {"", "   ", "short", "1234567"})
        void tooShortOrBlankIsRefused(String key) {
            assertThatThrownBy(() -> new IdempotencyScope(ALICE, "POST /posts", key))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void exactlyTheMinimumIsAccepted() {
            assertThat(new IdempotencyScope(ALICE, "POST /posts", "12345678").key())
                    .isEqualTo("12345678");
        }

        @Test
        void tooLongIsRefused() {
            assertThatThrownBy(() -> new IdempotencyScope(ALICE, "POST /posts", "k".repeat(129)))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("128");
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "key with spaces",
                "key\nwith-newline",
                "key\u0000with-nul",
                "key/with-slash",
                "key@with-at",
                "key{with-brace}",
        })
        void unusualCharactersAreRefused(String key) {
            // Narrow on purpose. The key ends up inside a Redis key, and a permissive rule here is one
            // somebody later relies on when building a key by concatenation.
            assertThatThrownBy(() -> new IdempotencyScope(ALICE, "POST /posts", key))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "018f5b7c-0000-7000-8000-00000000000a",
                "01HQ8Z9J2K3M4N5P6Q7R8S9T0V",
                "client:post:12345",
                "some_key.v2-final",
        })
        void realWorldKeyShapesAreAccepted(String key) {
            assertThat(new IdempotencyScope(ALICE, "POST /posts", key).key()).isEqualTo(key);
        }

        @Test
        void surroundingWhitespaceIsTrimmed() {
            assertThat(new IdempotencyScope(ALICE, "POST /posts", "  " + KEY + "  ").key())
                    .isEqualTo(KEY);
        }

        @Test
        @DisplayName("toString omits the client key")
        void toStringDoesNotLeakTheKey() {
            // Client-chosen, so it may embed something the client considered private.
            assertThat(new IdempotencyScope(ALICE, "POST /posts", KEY).toString())
                    .contains("POST /posts")
                    .doesNotContain(KEY);
        }
    }

    @Nested
    @DisplayName("request fingerprint")
    class Fingerprint {

        @Test
        void identicalRequestsFingerprintIdentically() {
            assertThat(IdempotencyScope.fingerprint("POST", "/posts", "{\"body\":\"hi\"}"))
                    .isEqualTo(IdempotencyScope.fingerprint("POST", "/posts", "{\"body\":\"hi\"}"));
        }

        @Test
        void aDifferentBodyFingerprintsDifferently() {
            // This is what turns a reused key into a MISMATCH instead of a wrong replay.
            assertThat(IdempotencyScope.fingerprint("POST", "/posts", "{\"body\":\"hi\"}"))
                    .isNotEqualTo(IdempotencyScope.fingerprint("POST", "/posts", "{\"body\":\"bye\"}"));
        }

        @Test
        void aDifferentMethodOrRouteFingerprintsDifferently() {
            assertThat(IdempotencyScope.fingerprint("POST", "/posts", "x"))
                    .isNotEqualTo(IdempotencyScope.fingerprint("PUT", "/posts", "x"));
            assertThat(IdempotencyScope.fingerprint("POST", "/posts", "x"))
                    .isNotEqualTo(IdempotencyScope.fingerprint("POST", "/reports", "x"));
        }

        @Test
        @DisplayName("the fingerprint does not contain the body")
        void theFingerprintDoesNotEmbedContent() {
            // A body can be the text of a private message. Storing it in Redis for the entry's lifetime
            // would put user content somewhere with a different retention story from the database.
            String secret = "a-very-private-message";
            assertThat(IdempotencyScope.fingerprint("POST", "/messages", secret))
                    .doesNotContain(secret)
                    .hasSize(64)
                    .matches("[0-9a-f]{64}");
        }

        @Test
        void nullsAreTreatedAsEmptyRatherThanThrowing() {
            assertThat(IdempotencyScope.fingerprint(null, null, null)).hasSize(64);
        }

        @Test
        void theMethodIsCaseInsensitive() {
            assertThat(IdempotencyScope.fingerprint("post", "/posts", "x"))
                    .isEqualTo(IdempotencyScope.fingerprint("POST", "/posts", "x"));
        }
    }
}
