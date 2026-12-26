package com.nexora.comments.domain;

import com.nexora.comments.api.CommentActivity;
import com.nexora.comments.infrastructure.CommentActivityStore;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.identity.api.AccountDirectory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.Objects;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Implements {@link CommentActivity}. See the port for why it takes post ids and authorizes nothing.
 *
 * <p>The held queue is hydrated with the commenters' handles in one batched directory read, the same way the thread
 * read hydrates its page, so a queue of fifty is two queries rather than fifty-one.
 */
@Service
public class CommentActivityService implements CommentActivity {

    private final CommentActivityStore store;
    private final AccountDirectory accounts;
    private final CommentRepository comments;
    private final PostAccess posts;
    private final CommentReaderGate readerGate;
    private final CommentGifSupport gifs;

    public CommentActivityService(CommentActivityStore store, AccountDirectory accounts,
                                  CommentRepository comments, PostAccess posts,
                                  CommentReaderGate readerGate, CommentGifSupport gifs) {
        this.store = store;
        this.accounts = accounts;
        this.comments = comments;
        this.posts = posts;
        this.readerGate = readerGate;
        this.gifs = gifs;
    }

    @Override
    @Transactional(readOnly = true)
    public Map<LocalDate, Long> publishedDailyOnPosts(Collection<UUID> postIds, LocalDate from, LocalDate to) {
        if (postIds == null || postIds.isEmpty() || to.isBefore(from)) {
            return Map.of();
        }
        return Map.copyOf(store.publishedDailyOnPosts(postIds, from, to));
    }

    @Override
    @Transactional(readOnly = true)
    public List<HeldComment> heldOnPosts(Collection<UUID> postIds, Instant afterCreatedAt, UUID afterId,
                                         int limit) {
        if (postIds == null || postIds.isEmpty()) {
            return List.of();
        }
        int capped = Math.min(Math.max(limit, 1), MAX_HELD_PAGE);
        List<CommentActivityStore.HeldRow> rows = store.heldOnPosts(postIds, afterCreatedAt, afterId, capped);
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, AccountDirectory.Account> authors = accounts.findAllById(
                        rows.stream().map(CommentActivityStore.HeldRow::authorId).distinct().toList())
                .stream()
                .collect(Collectors.toMap(AccountDirectory.Account::userId, Function.identity(), (a, b) -> a));
        return rows.stream()
                .map(row -> {
                    AccountDirectory.Account author = authors.get(row.authorId());
                    return new HeldComment(
                            row.id(),
                            row.postId(),
                            row.authorId(),
                            author == null ? null : author.handle(),
                            author == null ? null : author.displayName(),
                            row.parentCommentId(),
                            row.depth(),
                            row.body(),
                            row.heldReason() == null ? CommentEntity.HeldReason.CONTROLS.name() : row.heldReason(),
                            row.createdAt(),
                            row.editedAt());
                })
                .toList();
    }
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, HeldGif> gifsForOwnHeld(NexoraPrincipal actor, List<HeldComment> page) {
        if (actor == null || actor.isAnonymous() || page == null || page.isEmpty()
                || page.size() > MAX_HELD_PAGE) return Map.of();
        Map<UUID, HeldComment> requested = new LinkedHashMap<>();
        for (HeldComment row : page) {
            if (row == null || row.commentId() == null || row.postId() == null || row.authorId() == null
                    || requested.putIfAbsent(row.commentId(), row) != null) return Map.of();
        }
        List<CommentEntity> current = comments.findAllById(requested.keySet()).stream()
                .filter(c -> c.getDeletedAt() == null && c.getState() == CommentEntity.State.HELD
                        && c.getGifMediaId() != null)
                .filter(c -> {
                    HeldComment row = requested.get(c.getId());
                    return row != null && Objects.equals(c.getPostId(), row.postId())
                            && Objects.equals(c.getAuthorId(), row.authorId());
                })
                .toList();
        Set<UUID> eligiblePosts = new HashSet<>();
        for (UUID postId : current.stream().map(CommentEntity::getPostId).distinct().toList()) {
            if (posts.resolveForActor(actor, postId)
                    .filter(post -> post.postId().equals(postId) && post.authorId().equals(actor.userId()))
                    .isPresent()) eligiblePosts.add(postId);
        }
        List<CommentEntity> authorized = current.stream().filter(c -> eligiblePosts.contains(c.getPostId())).toList();
        Set<UUID> immediate = readerGate.immediateGifAmong(actor, authorized);
        Map<UUID, MediaView> rendered = gifs.render(authorized.stream()
                .filter(c -> immediate.contains(c.getId()))
                .map(c -> new MediaAccess.CommentGifRef(c.getId(), c.getAuthorId(), c.getGifMediaId()))
                .toList());
        Map<UUID, HeldGif> result = new LinkedHashMap<>();
        for (CommentEntity c : authorized) {
            MediaView media = rendered.get(c.getId());
            result.put(c.getId(), media == null ? new HeldGif(null, Boolean.TRUE) : new HeldGif(media, null));
        }
        return Map.copyOf(result);
    }
}
