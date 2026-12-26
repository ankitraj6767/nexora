package com.nexora.creators.domain;

import com.nexora.comments.api.CommentActivity;
import com.nexora.creators.api.CreatorHeldComment;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.CreatorContent;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * The creator's held-comment queue across their recent posts: {@code GET /creators/me/comments/held}.
 *
 * <p>The per-post queue ({@code GET /posts/{id}/comments/held}) answers "what is waiting on this post"; this answers
 * "what is waiting for me", which is the question somebody with two hundred posts actually has. The post set is the
 * caller's own recent live posts from {@link CreatorContent} — the same "you wrote the post" rule
 * {@code comments} applies to every moderation route — so the list can hold nothing the caller could not already act
 * on one post at a time. Acting on an entry still goes through those per-comment routes, which re-check.
 *
 * <p>Oldest first, keyset-paged on {@code (createdAt, commentId)} with a signed cursor bound to the caller. The key
 * is the full-precision instant ({@link CursorKeys#instant}), not epoch milliseconds: two comments inside one
 * millisecond would otherwise repeat across a page boundary.
 */
@Service
public class CreatorCommentInboxService {

    static final String ENDPOINT = "creators.comments.held";
    static final int DEFAULT_LIMIT = 20;
    /** One below the port's page ceiling, so the look-ahead row that decides "is there more" always fits. */
    static final int MAX_LIMIT = 25;
    /** How much of the post's text identifies it in the queue. Code points, so an emoji is never split. */
    static final int EXCERPT_CODE_POINTS = 140;

    private final CreatorContent content;
    private final CommentActivity comments;
    private final PostFeedHydration posts;
    private final SignedCursor cursors;
    private final Clock clock;

    public CreatorCommentInboxService(CreatorContent content, CommentActivity comments, PostFeedHydration posts,
                                      SignedCursor cursors, Clock clock) {
        this.content = content;
        this.comments = comments;
        this.posts = posts;
        this.cursors = cursors;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public Page<CreatorHeldComment> held(NexoraPrincipal actor, String cursor, Integer limit) {
        int capped = Math.clamp(limit == null ? DEFAULT_LIMIT : limit, 1, MAX_LIMIT);
        String filter = SignedCursor.filterHash();
        Optional<Cursor> after = cursors.decode(cursor, actor.userId(), ENDPOINT, filter);

        List<UUID> own = content.recentOwnPostIds(actor.userId(), CreatorContent.MAX_POSTS);
        if (own.isEmpty()) {
            return Page.last(List.of());
        }

        Instant afterAt = after.map(c -> CursorKeys.instant(c.sortKey())).orElse(null);
        UUID afterId = after.map(Cursor::lastId).orElse(null);
        List<CommentActivity.HeldComment> fetched = comments.heldOnPosts(own, afterAt, afterId, capped + 1);
        boolean more = fetched.size() > capped;
        List<CommentActivity.HeldComment> page = more ? fetched.subList(0, capped) : fetched;
        if (page.isEmpty()) {
            return Page.last(List.of());
        }

        // The posts, through the ordinary gate, for the excerpt and the page byline. One batch for the page.
        Map<UUID, PostView> byId = posts.hydrate(actor, page.stream()
                        .map(CommentActivity.HeldComment::postId).distinct().toList())
                .stream()
                .collect(Collectors.toMap(PostView::id, Function.identity(), (a, b) -> a));

        Map<UUID, CommentActivity.HeldGif> gifs = comments.gifsForOwnHeld(actor, page);
        List<CreatorHeldComment> items = page.stream().map(held -> {
            PostView post = byId.get(held.postId());
            CommentActivity.HeldGif gif = gifs.get(held.commentId());
            return new CreatorHeldComment(
                    held.commentId(), held.postId(), held.authorId(), held.authorHandle(), held.authorDisplayName(),
                    held.parentCommentId(), held.depth(), held.body(), held.heldReason(), held.createdAt(),
                    held.editedAt(),
                    post == null ? null : excerpt(post.body()),
                    post == null || post.authorPage() == null ? null : post.authorPage().name(),
                    gif == null ? null : gif.gif(), gif == null ? null : gif.gifUnavailable());
        }).toList();

        String next = null;
        if (more) {
            CommentActivity.HeldComment last = page.get(page.size() - 1);
            next = cursors.encode(new Cursor(last.createdAt().toString(), last.commentId(), actor.userId(),
                    ENDPOINT, filter, clock.instant()));
        }
        return Page.of(items, next);
    }

    /** The start of a post body, whole code points only, with an ellipsis when cut. Null for a blank body. */
    static String excerpt(String body) {
        if (body == null || body.isBlank()) {
            return null;
        }
        String text = body.strip();
        if (text.codePointCount(0, text.length()) <= EXCERPT_CODE_POINTS) {
            return text;
        }
        int end = text.offsetByCodePoints(0, EXCERPT_CODE_POINTS);
        return text.substring(0, end).stripTrailing() + "…";
    }
}
