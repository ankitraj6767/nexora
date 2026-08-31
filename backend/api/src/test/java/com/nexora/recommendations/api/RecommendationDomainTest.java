package com.nexora.recommendations.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link RecommendationDomain} and {@link RecommendationView}.
 *
 * <p>Small enums with real consequences: the TTL decides how stale a suggestion may be, and the per-owner cap is the
 * whole of the diversity stage.
 */
@DisplayName("RecommendationDomain")
class RecommendationDomainTest {

    @Nested
    @DisplayName("cache TTL")
    class CacheTtl {

        @ParameterizedTest
        @EnumSource(RecommendationDomain.class)
        @DisplayName("is positive for every domain, so no candidate set is born expired")
        void everyTtlIsPositive(RecommendationDomain domain) {
            assertThat(domain.cacheTtl()).isGreaterThan(Duration.ZERO);
        }

        @Test
        @DisplayName("decays fastest for short videos and slowest for topics")
        void ttlTracksHowFastTheSignalDecays() {
            // Per domain because the underlying signal decays at different rates. A person you may know is still a
            // person you may know tomorrow; a short-video candidate set from yesterday is stale, because the whole
            // surface is about what is new.
            assertThat(RecommendationDomain.SHORT_VIDEOS.cacheTtl())
                    .isLessThan(RecommendationDomain.POSTS.cacheTtl());
            assertThat(RecommendationDomain.POSTS.cacheTtl())
                    .isLessThan(RecommendationDomain.PEOPLE.cacheTtl());
            assertThat(RecommendationDomain.PEOPLE.cacheTtl())
                    .isLessThan(RecommendationDomain.TOPICS.cacheTtl());
        }
    }

    @Nested
    @DisplayName("diversity cap")
    class Diversity {

        @Test
        @DisplayName("is one for the person-shaped domains, because two suggestions of the same account is a bug")
        void personDomainsAllowOnePerOwner() {
            assertThat(RecommendationDomain.PEOPLE.maxPerOwner()).isEqualTo(1);
            assertThat(RecommendationDomain.CREATORS.maxPerOwner()).isEqualTo(1);
            assertThat(RecommendationDomain.COMMUNITIES.maxPerOwner()).isEqualTo(1);
        }

        @Test
        @DisplayName("allows two per author for content, because repetition is tolerable there")
        void contentDomainsAllowTwo() {
            assertThat(RecommendationDomain.POSTS.maxPerOwner()).isEqualTo(2);
            assertThat(RecommendationDomain.SHORT_VIDEOS.maxPerOwner()).isEqualTo(2);
        }

        @Test
        @DisplayName("does not apply to topics, which have no owner")
        void topicsHaveNoOwner() {
            assertThat(RecommendationDomain.TOPICS.maxPerOwner()).isEqualTo(Integer.MAX_VALUE);
        }

        @ParameterizedTest
        @EnumSource(RecommendationDomain.class)
        @DisplayName("is at least one, so no domain is capped to nothing")
        void capIsNeverZero(RecommendationDomain domain) {
            assertThat(domain.maxPerOwner()).isGreaterThanOrEqualTo(1);
        }
    }

    @Nested
    @DisplayName("the name set")
    class Names {

        @Test
        @DisplayName("covers every enum value, so a client name cannot silently fail to resolve")
        void namesMatchTheEnum() {
            assertThat(RecommendationDomain.NAMES)
                    .hasSize(RecommendationDomain.values().length);
            for (RecommendationDomain domain : RecommendationDomain.values()) {
                assertThat(RecommendationDomain.NAMES).contains(domain.name());
            }
        }
    }

    @Nested
    @DisplayName("reason codes")
    class Reasons {

        @Test
        @DisplayName("every published code is in the explainable set")
        void publishedCodesAreExplainable() {
            // A code a client cannot render becomes a suggestion with no explanation, which brief §69 rules out —
            // and an unexplained suggestion is one nobody can steer.
            assertThat(RecommendationView.EXPLAINABLE_CODES).contains(
                    RecommendationView.MUTUAL_FRIENDS,
                    RecommendationView.FOLLOWS_YOU,
                    RecommendationView.SHARED_COMMUNITIES,
                    RecommendationView.FRIENDS_ARE_MEMBERS,
                    RecommendationView.MATCHES_INTEREST,
                    RecommendationView.POPULAR_IN_CATEGORY,
                    RecommendationView.ENGAGED_BY_FOLLOWING,
                    RecommendationView.TRENDING_NOW,
                    RecommendationView.FALLBACK_POPULAR);
        }

        @Test
        @DisplayName("isExplainable is false for an unknown code, so a client renders nothing rather than a raw string")
        void unknownCodeIsNotExplainable() {
            RecommendationView unknown = new RecommendationView(java.util.UUID.randomUUID(),
                    RecommendationDomain.PEOPLE, 1.0, "SOME_FUTURE_CODE", null);
            assertThat(unknown.isExplainable()).isFalse();

            RecommendationView known = new RecommendationView(java.util.UUID.randomUUID(),
                    RecommendationDomain.PEOPLE, 1.0, RecommendationView.MUTUAL_FRIENDS, 3);
            assertThat(known.isExplainable()).isTrue();
        }

        @Test
        @DisplayName("a null reason is not explainable")
        void nullReasonIsNotExplainable() {
            RecommendationView none = new RecommendationView(java.util.UUID.randomUUID(),
                    RecommendationDomain.POSTS, 0.5, null, null);
            assertThat(none.isExplainable()).isFalse();
        }
    }
}
