package com.nexora.pages.api;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link PageRole} and {@link PageState}.
 *
 * <p>The ranking test is the one that earns its place. {@code TODO.md} records a real defect of exactly this shape in
 * {@code TrustLevel}: an enum whose lowest-privilege member was declared last, compared by ordinal, so the most
 * restricted value out-ranked every other. {@link PageRole} declares {@code ANALYST} last and is the same trap, so
 * the ordering is asserted rather than assumed.
 */
@DisplayName("PageRole")
class PageRoleTest {

    @Nested
    @DisplayName("ranking")
    class Ranking {

        @Test
        @DisplayName("ADMIN outranks EDITOR outranks ANALYST, despite ANALYST being declared last")
        void rankingIsNotOrdinal() {
            assertThat(PageRole.ADMIN.outranks(PageRole.EDITOR)).isTrue();
            assertThat(PageRole.ADMIN.outranks(PageRole.ANALYST)).isTrue();
            assertThat(PageRole.EDITOR.outranks(PageRole.ANALYST)).isTrue();

            // The direction that an ordinal comparison would get wrong. ANALYST.ordinal() is 2 and ADMIN.ordinal()
            // is 0, so `this.ordinal() > other.ordinal()` would say an analyst outranks an admin — which would make
            // every "at least EDITOR" gate admit an analyst.
            assertThat(PageRole.ANALYST.outranks(PageRole.ADMIN)).isFalse();
            assertThat(PageRole.ANALYST.outranks(PageRole.EDITOR)).isFalse();
            assertThat(PageRole.EDITOR.outranks(PageRole.ADMIN)).isFalse();
        }

        @ParameterizedTest
        @EnumSource(PageRole.class)
        @DisplayName("no role outranks itself, so an equality check is never satisfied by the ranking")
        void noRoleOutranksItself(PageRole role) {
            assertThat(role.outranks(role)).isFalse();
        }
    }

    @Nested
    @DisplayName("capabilities")
    class Capabilities {

        @Test
        @DisplayName("only ADMIN administers")
        void onlyAdminAdministers() {
            assertThat(PageRole.ADMIN.canAdminister()).isTrue();
            assertThat(PageRole.EDITOR.canAdminister()).isFalse();
            assertThat(PageRole.ANALYST.canAdminister()).isFalse();
        }

        @Test
        @DisplayName("ANALYST cannot publish, which is the entire reason the role exists")
        void analystCannotPublish() {
            // "Let the agency see the numbers" must not require handing over the ability to post. A role model with
            // only admin-and-editor forces exactly that, and a contractor with publish rights they never needed is
            // the most common way a brand account gets compromised.
            assertThat(PageRole.ANALYST.canPublish()).isFalse();
            assertThat(PageRole.EDITOR.canPublish()).isTrue();
            assertThat(PageRole.ADMIN.canPublish()).isTrue();
        }

        @ParameterizedTest
        @EnumSource(PageRole.class)
        @DisplayName("every role can read insights, including ANALYST")
        void everyRoleReadsInsights(PageRole role) {
            assertThat(role.canReadInsights()).isTrue();
        }
    }

    @Nested
    @DisplayName("PageState")
    class States {

        @Test
        @DisplayName("only PUBLISHED is publicly visible, so a draft is invisible to non-role-holders")
        void onlyPublishedIsPublic() {
            assertThat(PageState.PUBLISHED.isPublic()).isTrue();
            assertThat(PageState.DRAFT.isPublic()).isFalse();
            assertThat(PageState.UNPUBLISHED.isPublic()).isFalse();
        }

        @Test
        @DisplayName("only PUBLISHED accepts content, so an editor on a draft cannot post")
        void onlyPublishedAcceptsContent() {
            assertThat(PageState.PUBLISHED.acceptsContent()).isTrue();
            assertThat(PageState.DRAFT.acceptsContent()).isFalse();
            assertThat(PageState.UNPUBLISHED.acceptsContent()).isFalse();
        }
    }
}
