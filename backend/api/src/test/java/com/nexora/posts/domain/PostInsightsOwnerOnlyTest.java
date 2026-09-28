package com.nexora.posts.domain;

import com.nexora.pages.api.PageAccess;
import com.nexora.pages.api.PageRole;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.posts.infrastructure.ShareBreakdownRow;
import com.nexora.privacy.api.Audience;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code GET /posts/{postId}/insights} answers the post's author, and on a page post the page's role holders — and
 * answers everybody else exactly as it answers for a post that does not exist.
 *
 * <p>The indistinguishability is the property: a {@code 403} for "not yours" would let anybody confirm that an id
 * names a real post, and for a friends-only post that is the disclosure its audience exists to prevent.
 */
class PostInsightsOwnerOnlyTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID STRANGER = Uuid7.generate();
    private static final UUID PAGE = Uuid7.generate();

    private final PostRepository posts = Mockito.mock(PostRepository.class);
    private final PageAccess pages = Mockito.mock(PageAccess.class);
    private final PostInsightsService insights =
            new PostInsightsService(posts, pages, Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    @DisplayName("the author gets the numbers, with reposts and quotes counted separately")
    void authorReads() {
        PostEntity post = ordinaryPost(Audience.FRIENDS);
        when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
        when(posts.countSharesOf(post.getId())).thenReturn(new ShareBreakdownRow(3L, 2L));

        PostInsightsService.Insights result = insights.insights(principal(AUTHOR), post.getId());

        assertThat(result.postId()).isEqualTo(post.getId());
        assertThat(result.impressions()).isZero();
        assertThat(result.uniqueViewers()).isZero();
        assertThat(result.reposts()).isEqualTo(3);
        assertThat(result.quotes()).isEqualTo(2);
        assertThat(result.asOf()).isEqualTo(NOW);
    }

    @Test
    @DisplayName("impressions and unique viewers are the post's counters: numbers only, no viewer anywhere")
    void impressionsAndUniqueViewers() {
        PostEntity post = ordinaryPost(Audience.FRIENDS);
        org.springframework.test.util.ReflectionTestUtils.setField(post, "impressionCount", 12L);
        org.springframework.test.util.ReflectionTestUtils.setField(post, "uniqueViewerCount", 9L);
        when(posts.findLive(post.getId())).thenReturn(Optional.of(post));

        PostInsightsService.Insights result = insights.insights(principal(AUTHOR), post.getId());

        assertThat(result.impressions()).isEqualTo(12);
        assertThat(result.uniqueViewers()).isEqualTo(9);
        // The response shape has no component that could carry who viewed.
        assertThat(PostInsightsService.Insights.class.getRecordComponents())
                .extracting(java.lang.reflect.RecordComponent::getType)
                .allMatch(type -> type == long.class || type == UUID.class || type == Instant.class);
    }

    @Test
    @DisplayName("somebody else's post is POST_NOT_FOUND, and nothing about it is counted")
    void strangerIsNotFound() {
        PostEntity post = ordinaryPost(Audience.PUBLIC);
        when(posts.findLive(post.getId())).thenReturn(Optional.of(post));

        assertNotFound(() -> insights.insights(principal(STRANGER), post.getId()));
        verify(posts, never()).countSharesOf(any());
    }

    @Test
    @DisplayName("a missing post and somebody else's post are the same answer")
    void absentIsTheSameAnswer() {
        UUID missing = Uuid7.generate();
        when(posts.findLive(missing)).thenReturn(Optional.empty());

        assertNotFound(() -> insights.insights(principal(STRANGER), missing));
    }

    @Test
    @DisplayName("an anonymous caller never qualifies, even for a public post")
    void anonymousNeverQualifies() {
        PostEntity post = ordinaryPost(Audience.PUBLIC);

        assertThat(insights.mayRead(NexoraPrincipal.anonymous(), post)).isFalse();
        assertThat(insights.mayRead(null, post)).isFalse();
    }

    @Test
    @DisplayName("on a page post, any role on that page reads insights — including ANALYST")
    void pageRoleHoldersRead() {
        // ANALYST is the role that exists precisely so "let the agency see the numbers" does not mean handing over
        // publish rights; refusing it here would push brands back to over-granting EDITOR.
        PostEntity post = pagePost();
        when(pages.rolesOf(STRANGER)).thenReturn(Map.of(PAGE, PageRole.ANALYST));

        assertThat(insights.mayRead(principal(STRANGER), post)).isTrue();
    }

    @Test
    @DisplayName("on a page post, a role on a different page does not count")
    void roleOnAnotherPageDoesNotCount() {
        PostEntity post = pagePost();
        when(pages.rolesOf(STRANGER)).thenReturn(Map.of(Uuid7.generate(), PageRole.ADMIN));
        when(posts.findLive(post.getId())).thenReturn(Optional.of(post));

        assertNotFound(() -> insights.insights(principal(STRANGER), post.getId()));
    }

    @Test
    @DisplayName("the operator who published as the page still reads their own post")
    void operatorReads() {
        PostEntity post = pagePost();
        when(pages.rolesOf(AUTHOR)).thenReturn(Map.of());

        assertThat(insights.mayRead(principal(AUTHOR), post)).isTrue();
    }

    @Test
    @DisplayName("an ordinary post never consults page roles")
    void ordinaryPostSkipsPages() {
        PostEntity post = ordinaryPost(Audience.PUBLIC);

        insights.mayRead(principal(STRANGER), post);

        verify(pages, never()).rolesOf(any());
    }

    // ------------------------------------------------------------------ fixtures

    private static void assertNotFound(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code())
                .isEqualTo(ErrorCode.POST_NOT_FOUND);
    }

    private static PostEntity ordinaryPost(Audience audience) {
        return PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "hello", audience,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static PostEntity pagePost() {
        return PostEntity.publishAsPage(Uuid7.generate(), AUTHOR, PAGE, PostEntity.Kind.TEXT, "hello",
                Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
