package com.nexora.translation.domain;

import com.nexora.comments.api.CommentAccess;
import com.nexora.comments.domain.CommentEntity;
import com.nexora.comments.domain.CommentTextService;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.domain.PostEntity;
import com.nexora.posts.domain.PostTextService;
import com.nexora.posts.domain.PostVisibility;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The two gated text ports translation reads through: the body never leaves when the reader's gate refuses — a
 * block, an audience, a withheld comment — and the refusal is indistinguishable from absence.
 */
@DisplayName("translation: the text ports run the read gate first")
class TranslationSourceGateTest {

    private static final UUID POST = Uuid7.generate();
    private static final UUID COMMENT = Uuid7.generate();

    private static NexoraPrincipal reader() {
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static PostEntity post() {
        PostEntity post = Mockito.mock(PostEntity.class);
        when(post.getId()).thenReturn(POST);
        when(post.getBody()).thenReturn("नमस्ते");
        when(post.getLanguage()).thenReturn("hi");
        when(post.getAudience()).thenReturn(Audience.FRIENDS);
        return post;
    }

    @Test
    @DisplayName("a post the gate refuses yields nothing, not its body")
    void postRefused() {
        PostRepository posts = Mockito.mock(PostRepository.class);
        PostVisibility visibility = Mockito.mock(PostVisibility.class);
        PostEntity post = post();
        when(posts.findLive(POST)).thenReturn(Optional.of(post));
        when(visibility.decide(any(), any())).thenReturn(PrivacyDecision.denyNotFound(ErrorCode.POST_NOT_FOUND,
                PrivacyDecision.Rule.BLOCK, "blocked"));

        assertThat(new PostTextService(posts, visibility).readableBy(reader(), POST)).isEmpty();
        verify(post, never()).getBody();
    }

    @Test
    @DisplayName("a post the gate allows yields its body, language and audience")
    void postAllowed() {
        PostRepository posts = Mockito.mock(PostRepository.class);
        PostVisibility visibility = Mockito.mock(PostVisibility.class);
        PostEntity post = post();
        when(posts.findLive(POST)).thenReturn(Optional.of(post));
        when(visibility.decide(any(), any())).thenReturn(PrivacyDecision.allow());

        assertThat(new PostTextService(posts, visibility).readableBy(reader(), POST)).hasValueSatisfying(text -> {
            assertThat(text.body()).isEqualTo("नमस्ते");
            assertThat(text.language()).isEqualTo("hi");
            assertThat(text.audience()).isEqualTo("FRIENDS");
            assertThat(text.toString()).doesNotContain("नमस्ते");
        });
    }

    @Test
    @DisplayName("a comment the composite gate refuses is never read from the repository")
    void commentRefused() {
        CommentAccess access = Mockito.mock(CommentAccess.class);
        CommentRepository comments = Mockito.mock(CommentRepository.class);
        when(access.resolveForReader(any(), any())).thenReturn(Optional.empty());

        assertThat(new CommentTextService(access, comments).readableBy(reader(), COMMENT)).isEmpty();
        verify(comments, never()).findLive(any());
    }

    @Test
    @DisplayName("a comment the gate allows yields its body and post")
    void commentAllowed() {
        CommentAccess access = Mockito.mock(CommentAccess.class);
        CommentRepository comments = Mockito.mock(CommentRepository.class);
        CommentEntity comment = Mockito.mock(CommentEntity.class);
        when(comment.getId()).thenReturn(COMMENT);
        when(comment.getPostId()).thenReturn(POST);
        when(comment.getBody()).thenReturn("reply");
        when(access.resolveForReader(any(), any())).thenReturn(Optional.of(
                new CommentAccess.CommentFacts(COMMENT, POST, Uuid7.generate(), Uuid7.generate(), null)));
        when(comments.findLive(COMMENT)).thenReturn(Optional.of(comment));

        assertThat(new CommentTextService(access, comments).readableBy(reader(), COMMENT))
                .hasValueSatisfying(text -> {
                    assertThat(text.body()).isEqualTo("reply");
                    assertThat(text.postId()).isEqualTo(POST);
                });
    }
}
