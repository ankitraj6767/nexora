package com.nexora.posts.domain;

import com.nexora.pages.api.PageAccess;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.PagePerformance;
import com.nexora.posts.api.PostView;
import com.nexora.privacy.api.Audience;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Publishing as a page, at the levels that can be checked without a database.
 *
 * <p>Follows the selection {@code CommunityPostTest} established: the entity factory carries the rules that would
 * otherwise be found as a constraint violation in production, and the pure derivations carry the ones that would
 * otherwise be found as a privacy incident.
 *
 * <p>Most of these assert an <b>absence</b>, which is the shape that matters for this feature. A page post that
 * quietly kept its operator's handle, or quietly accepted a {@code FRIENDS} audience, would look completely
 * correct in every screenshot and would be wrong in the one way nobody checks.
 */
class PageAuthorshipTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID OPERATOR = Uuid7.generate();
    private static final UUID PAGE = Uuid7.generate();

    // ------------------------------------------------------------------ the factory

    @Nested
    @DisplayName("PostEntity.publishAsPage")
    class Factory {

        @Test
        @DisplayName("requires a page, so an ordinary post cannot be built through it")
        void pageIsRequired() {
            assertThatThrownBy(() -> PostEntity.publishAsPage(
                    Uuid7.generate(), OPERATOR, null, PostEntity.Kind.TEXT, "hello", Audience.PUBLIC,
                    PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("requires a page");
        }

        @Test
        @DisplayName("still records the account that pressed publish")
        void authorIsStillAnAccount() {
            // The load-bearing half of the design. author_id is what a moderation case, a rate limit, a posting
            // restriction and the audit trail act on, and none of them can act on a page.
            PostEntity post = publish(Audience.PUBLIC);

            assertThat(post.getAuthorId()).isEqualTo(OPERATOR);
            assertThat(post.getAuthorPageId()).isEqualTo(PAGE);
        }

        @Test
        @DisplayName("refuses every audience narrower than PUBLIC rather than widening or narrowing it")
        void narrowerAudiencesAreRefused() {
            // Each of these is defined by the *author's* relationship graph, and on a page post the author is an
            // employee. A FRIENDS page post would be a brand announcement visible to one operator's friends.
            for (Audience audience : Audience.values()) {
                if (audience == Audience.PUBLIC) {
                    continue;
                }
                assertThatThrownBy(() -> publish(audience))
                        .as("audience %s must be refused, not reconciled", audience)
                        .isInstanceOf(IllegalArgumentException.class)
                        .hasMessageContaining("PUBLIC");
            }
        }

        @Test
        @DisplayName("is never in a community, so the two features cannot be composed by accident")
        void neverInACommunity() {
            // There is no factory that takes both, which is the enforcement. Community membership is held by an
            // account and a page cannot hold one, so a page post inside a community would be admitted by the
            // container gate on the strength of the operator's membership.
            PostEntity post = publish(Audience.PUBLIC);

            assertThat(post.getCommunityId()).isNull();
            assertThat(post.isPendingApproval())
                    .as("a page post can never be held for a community's approval, because it is never in one")
                    .isFalse();
        }

        @Test
        @DisplayName("is published immediately, with no draft or pending state to reach")
        void publishedImmediately() {
            assertThat(publish(Audience.PUBLIC).getState()).isEqualTo(PostEntity.State.PUBLISHED);
        }

        private PostEntity publish(Audience audience) {
            return PostEntity.publishAsPage(Uuid7.generate(), OPERATOR, PAGE, PostEntity.Kind.TEXT,
                    "hello", audience, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
        }
    }

    // ------------------------------------------------------------------ the publish gate

    @Nested
    @DisplayName("PageAccess.PublishEligibility")
    class Eligibility {

        @Test
        @DisplayName("only ALLOWED is allowed, so a new refusal cannot default to permitting")
        void onlyAllowedIsAllowed() {
            // The enum exists so `posts` can choose a refusal per outcome. If a value were ever added and the
            // caller's switch not updated, the compiler catches it — but isAllowed() must not be the thing that
            // silently lets it through.
            for (PageAccess.PublishEligibility value : PageAccess.PublishEligibility.values()) {
                assertThat(value.isAllowed())
                        .as("%s", value)
                        .isEqualTo(value == PageAccess.PublishEligibility.ALLOWED);
            }
        }

        @Test
        @DisplayName("distinguishes an invisible page from a visible one the caller cannot publish from")
        void invisibleIsDistinctFromForbidden() {
            // The distinction is the whole reason this is not a boolean: a DRAFT page is secret, so it must
            // produce a 404, while a page the caller can plainly see must produce a 403.
            assertThat(PageAccess.PublishEligibility.PAGE_NOT_VISIBLE)
                    .isNotEqualTo(PageAccess.PublishEligibility.NOT_A_PUBLISHER);
        }
    }

    // ------------------------------------------------------------------ the byline

    @Nested
    @DisplayName("PostView.AuthorPage")
    class Byline {

        /**
         * The regression this feature's smoke suite caught, pinned where it is cheap to run.
         *
         * <p>The projection asked "did the byline resolve?" where it should have asked "is this a page post?". A
         * page that is unpublished or deleted has no {@code PageAccess.summary}, so the byline resolves to null —
         * and the first version of that code then treated the post as an ordinary one and disclosed the operator's
         * handle. Unpublishing a page retroactively named the employee who had posted for it, which is the worst
         * possible moment for it: taking a page down is exactly when somebody goes looking for who ran it.
         *
         * <p>The projection itself needs a database, so what is pinned here is the property it has to key on: the
         * row's page id survives the page becoming invisible, and is therefore the safe thing to withhold on.
         */
        @Test
        @DisplayName("a page post still knows it is one after its page stops being visible")
        void pageIdSurvivesTheByline() {
            PostEntity post = PostEntity.publishAsPage(Uuid7.generate(), OPERATOR, PAGE,
                    PostEntity.Kind.TEXT, "hello", Audience.PUBLIC,
                    PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);

            // The byline is a lookup that can fail. This is a column that cannot.
            assertThat(post.getAuthorPageId())
                    .as("withholding the operator must key on this, never on whether the page resolved")
                    .isEqualTo(PAGE);
        }

        @Test
        @DisplayName("carries no operator and no owner, so a byline cannot leak who runs the page")
        void carriesNoOperator() {
            /*
             * Asserted structurally rather than by inspection. The record's component list is the contract: a
             * later change that added `ownerUserId` "for convenience" would be a privacy regression that no
             * behavioural test would catch, because nothing would start failing — a new field simply appears in
             * the JSON.
             */
            assertThat(PostView.AuthorPage.class.getRecordComponents())
                    .extracting(java.lang.reflect.RecordComponent::getName)
                    .containsExactly("pageId", "slug", "name", "verified", "avatarMediaId");
        }
    }

    // ------------------------------------------------------------------ engagement rate

    @Nested
    @DisplayName("PagePerformance.Totals")
    class Totals {

        @Test
        @DisplayName("reports no rate at all when nothing was seen, rather than a rate of zero")
        void noImpressionsMeansNoRate() {
            // Zero would read as "nobody engaged" when the truth is "nobody saw it", and those call for opposite
            // responses from whoever is reading the dashboard.
            assertThat(new PagePerformance.Totals(3, 0, 0, 0, 0).engagementRate()).isNull();
            assertThat(PagePerformance.Totals.NONE.engagementRate()).isNull();
        }

        @Test
        @DisplayName("counts every deliberate action, not just reactions")
        void ratesAllThreeActions() {
            // 2 + 3 + 5 = 10 actions over 100 impressions.
            assertThat(new PagePerformance.Totals(1, 2, 3, 5, 100).engagementRate())
                    .isEqualTo(0.1d);
        }

        @Test
        @DisplayName("a page that has published nothing reports zeros rather than failing")
        void emptyIsZeroNotAbsent() {
            // "No posts yet" and "the numbers are unavailable" are different facts, and a dashboard that
            // conflated them would tell every new page its insights were broken.
            assertThat(PagePerformance.Totals.NONE.posts()).isZero();
            assertThat(PagePerformance.Totals.NONE.impressions()).isZero();
        }
    }

    // ------------------------------------------------------------------ the composer gate

    @Nested
    @DisplayName("can-publish, as a dashboard renders it")
    class CanPublish {

        /**
         * The conjunction the dashboard shows and the publish path enforces.
         *
         * <p>Enumerated over every role and state pair, because this is the value a client uses to decide whether
         * to draw a composer at all — and a composer drawn where the action would be refused is the exact defect
         * the audit of this repo opened with.
         */
        @Test
        @DisplayName("needs a publishing role AND a page that accepts content")
        void roleAndStateTogether() {
            for (PageRole role : PageRole.values()) {
                for (PageState state : PageState.values()) {
                    boolean expected = (role == PageRole.ADMIN || role == PageRole.EDITOR)
                            && state == PageState.PUBLISHED;

                    assertThat(role.canPublish() && state.acceptsContent())
                            .as("%s on a %s page", role, state)
                            .isEqualTo(expected);
                }
            }
        }

        @Test
        @DisplayName("an analyst can read insights but never publish, whatever the page's state")
        void analystNeverPublishes() {
            // The role exists so "let the agency see the numbers" does not hand over publish rights.
            assertThat(PageRole.ANALYST.canReadInsights()).isTrue();
            assertThat(PageRole.ANALYST.canPublish()).isFalse();
        }
    }
}
