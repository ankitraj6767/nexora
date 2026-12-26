package com.nexora.creators.domain;

import com.nexora.comments.api.CommentActivity;
import com.nexora.creators.api.CreatorHeldComment;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.CreatorContent;
import com.nexora.posts.api.PostFeedHydration;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** {@code GET /creators/me/comments/held}: the caller's own posts only, keyset paging, and the excerpt. */
@DisplayName("creator held-comment queue")
class CreatorCommentInboxServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T15:00:00Z");

    private final CreatorContent content = Mockito.mock(CreatorContent.class);
    private final CommentActivity comments = Mockito.mock(CommentActivity.class);
    private final PostFeedHydration posts = Mockito.mock(PostFeedHydration.class);
    private final SignedCursor cursors = Mockito.mock(SignedCursor.class);
    private final CreatorCommentInboxService service = new CreatorCommentInboxService(content, comments, posts,
            cursors, Clock.fixed(NOW, ZoneOffset.UTC));

    private final UUID me = Uuid7.generate();
    private final NexoraPrincipal actor = new NexoraPrincipal(me, Uuid7.generate(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            Set.of("pwd"), null, null, "en", "IN");

    private CommentActivity.HeldComment held(UUID postId, Instant at) {
        return new CommentActivity.HeldComment(Uuid7.generate(), postId, Uuid7.generate(), "someone", "Someone",
                null, 0, "hello", "CONTROLS", at, null);
    }

    @Test
    @DisplayName("reads held comments on the caller's own recent posts and pages with a look-ahead row")
    void ownPostsAndCursor() {
        UUID post = Uuid7.generate();
        when(cursors.decode(any(), eq(me), eq(CreatorCommentInboxService.ENDPOINT), anyString()))
                .thenReturn(Optional.empty());
        when(content.recentOwnPostIds(eq(me), anyInt())).thenReturn(List.of(post));
        List<CommentActivity.HeldComment> three = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            three.add(held(post, NOW.minusSeconds(100 - i)));
        }
        when(comments.heldOnPosts(eq(List.of(post)), isNull(), isNull(), eq(3))).thenReturn(three);
        when(posts.hydrate(eq(actor), any())).thenReturn(List.of());
        when(comments.gifsForOwnHeld(eq(actor), eq(three.subList(0, 2))))
                .thenReturn(Map.of(three.get(1).commentId(), new CommentActivity.HeldGif(null, true)));
        when(cursors.encode(any())).thenReturn("next-page");

        Page<CreatorHeldComment> page = service.held(actor, null, 2);

        verify(content).recentOwnPostIds(me, CreatorContent.MAX_POSTS);
        assertThat(page.items()).hasSize(2);
        verify(comments).gifsForOwnHeld(actor, three.subList(0, 2));
        assertThat(page.items().get(0).gifUnavailable()).isNull();
        assertThat(page.items().get(1).gifUnavailable()).isTrue();
        assertThat(page.items().get(1).gif()).isNull();
        assertThat(page.nextCursor()).isEqualTo("next-page");
        ArgumentCaptor<Cursor> cursor = ArgumentCaptor.forClass(Cursor.class);
        verify(cursors).encode(cursor.capture());
        // Full-precision instant of the last row returned, bound to the caller.
        assertThat(cursor.getValue().sortKey()).isEqualTo(three.get(1).createdAt().toString());
        assertThat(cursor.getValue().lastId()).isEqualTo(three.get(1).commentId());
        assertThat(cursor.getValue().principalId()).isEqualTo(me);
        assertThat(page.items().get(0).heldReason()).isEqualTo("CONTROLS");
        // The post could not be read through the gate, so it carries no excerpt rather than failing the queue.
        assertThat(page.items().get(0).postExcerpt()).isNull();
    }

    @Test
    @DisplayName("an account with no posts has an empty queue and no comment read")
    void noPosts() {
        when(cursors.decode(any(), eq(me), anyString(), anyString())).thenReturn(Optional.empty());
        when(content.recentOwnPostIds(eq(me), anyInt())).thenReturn(List.of());

        Page<CreatorHeldComment> page = service.held(actor, null, null);

        assertThat(page.items()).isEmpty();
        assertThat(page.nextCursor()).isNull();
        verify(comments, never()).heldOnPosts(any(), any(), any(), anyInt());
        verify(comments, never()).gifsForOwnHeld(any(), any());
    }

    @Test
    @DisplayName("the excerpt keeps whole code points and marks a cut")
    void excerpt() {
        assertThat(CreatorCommentInboxService.excerpt(null)).isNull();
        assertThat(CreatorCommentInboxService.excerpt("   ")).isNull();
        assertThat(CreatorCommentInboxService.excerpt("  short  ")).isEqualTo("short");

        String emoji = "😀".repeat(CreatorCommentInboxService.EXCERPT_CODE_POINTS + 5);
        String cut = CreatorCommentInboxService.excerpt(emoji);
        assertThat(cut).endsWith("…");
        assertThat(cut.codePointCount(0, cut.length())).isEqualTo(CreatorCommentInboxService.EXCERPT_CODE_POINTS + 1);
    }
}
