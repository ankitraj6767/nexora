package com.nexora.platform.cache;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link CacheKey}, whose entire job is to make two specific bugs unrepresentable.
 *
 * <p>The interesting property is <b>injectivity</b>: distinct part lists must produce distinct keys. If
 * they do not, one account's cached value is addressable by another account's key, which for
 * {@link CacheNamespace#RELATIONSHIP} means serving one viewer's privacy decision to a different viewer.
 * That is asserted directly rather than inferred from the fact that a separator is used.
 */
class CacheKeyTest {

    private static final UUID A = UUID.fromString("018f5b7c-0000-7000-8000-000000000001");
    private static final UUID B = UUID.fromString("018f5b7c-0000-7000-8000-000000000002");

    @Nested
    @DisplayName("injectivity")
    class Injectivity {

        @Test
        @DisplayName("the ambiguous split that a plain string concatenation would collapse")
        void distinctPartListsProduceDistinctKeys() {
            // "a:b" + "c" and "a" + "b:c" are the same string once joined. Both are refused, so the
            // encoding cannot be ambiguous — which is a stronger guarantee than picking a separator
            // the parts "probably" do not contain.
            assertThatThrownBy(() -> CacheKey.of("a:b", "c"))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("separator");
            assertThatThrownBy(() -> CacheKey.of("a", "b:c"))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("separator");
        }

        @Test
        void pairOrderIsSignificant() {
            // A relationship is not symmetric — what A may see of B is not what B may see of A — so
            // the pair key must not be either. A block has to evict both orderings for that reason.
            assertThat(CacheKey.of(A, B)).isNotEqualTo(CacheKey.of(B, A));
        }

        @Test
        void equalPartsProduceEqualKeys() {
            assertThat(CacheKey.of(A, B)).isEqualTo(CacheKey.of(A, B));
            assertThat(CacheKey.of(A, B)).hasSameHashCodeAs(CacheKey.of(A, B));
        }
    }

    @Nested
    @DisplayName("refusals")
    class Refusals {

        @ParameterizedTest
        @ValueSource(strings = {"", " ", "\t", "\n"})
        void blankPartsAreRefused(String blank) {
            assertThatThrownBy(() -> CacheKey.of(blank))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("blank");
        }

        @Test
        void noPartsAtAllIsRefused() {
            assertThatThrownBy(CacheKey::of)
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void aNullPartIsRefusedRatherThanStringified() {
            // Without the explicit check this would key on the literal "null", quietly collapsing
            // every absent value in a multi-part key onto one entry.
            assertThatThrownBy(() -> CacheKey.of("present", null))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("blank");
        }

        @Test
        void anOverlongPartIsRefused() {
            // A key is not a place to store content. Without a ceiling, a caller keying on
            // user-supplied text makes the Redis keyspace grow with the length of that text.
            assertThatThrownBy(() -> CacheKey.of("x".repeat(129)))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("128");
        }

        @Test
        void exactlyTheLimitIsAccepted() {
            assertThat(CacheKey.of("x".repeat(128)).value()).hasSize(128);
        }
    }

    @Nested
    @DisplayName("composition")
    class Composition {

        @Test
        void theNamespaceIsPartOfTheWireKeyAndNotOfTheCacheKey() {
            // The same CacheKey read from two namespaces must address two different entries, which is
            // what stops a profile projection being deserialised as a relationship snapshot.
            CacheKey key = CacheKey.of(A);
            String inProfile = CacheKey.compose("p:", CacheNamespace.PROFILE, key);
            String inRelationship = CacheKey.compose("p:", CacheNamespace.RELATIONSHIP, key);
            assertThat(inProfile).isNotEqualTo(inRelationship);
            assertThat(inProfile).isEqualTo("p:prof:" + A);
        }

        @Test
        void theScanPatternIsConfinedToItsNamespace() {
            assertThat(CacheKey.namespaceScanPattern("p:", CacheNamespace.PROFILE))
                    .isEqualTo("p:prof:*");
        }

        @Test
        @DisplayName("toString carries the key and never the value it addresses")
        void toStringIsTheKey() {
            assertThat(CacheKey.of(A)).hasToString(A.toString());
        }
    }
}
