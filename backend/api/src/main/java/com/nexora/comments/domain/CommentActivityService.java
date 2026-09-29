package com.nexora.comments.domain;

import com.nexora.comments.api.CommentActivity;
import com.nexora.comments.infrastructure.CommentActivityStore;
import com.nexora.identity.api.AccountDirectory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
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

    public CommentActivityService(CommentActivityStore store, AccountDirectory accounts) {
        this.store = store;
        this.accounts = accounts;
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
}
