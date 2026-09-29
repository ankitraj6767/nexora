package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Near-duplicate post clusters, for the moderation console only.
 *
 * <h2>What a cluster is</h2>
 * Posts from <em>different</em> accounts whose bodies hash to the same 64-bit SimHash
 * ({@code posts_post.simhash}) inside a recent window. Exact hash equality, not a Hamming-distance search: that is
 * what the write path already signals on ({@code DUPLICATE_CONTENT}), and it needs no new index.
 *
 * <h2>Why this exists and what it must not become</h2>
 * A cluster is evidence for a human, never a verdict. The most duplicated bodies on a social platform are innocent
 * ones ("Happy birthday!"), which is why the write path refuses nothing. The console shows a reviewer <em>which
 * accounts</em> share a body so a coordinated campaign is visible as one thing rather than forty reports.
 *
 * <p>No body text crosses this port. A reviewer reads a member post through the case-scoped content lookup, which
 * requires a justification and is audited; this port gives ids, counts and times only.
 *
 * <p>The hash is returned as a decimal string because a JavaScript number cannot hold a 64-bit value exactly.
 */
public interface DuplicateClusters {

    int MAX_WINDOW_HOURS = 24 * 7;

    List<Cluster> clusters(Instant since, int minAuthors, int limit);

    List<Member> members(long simhash, Instant since, int limit);

    record Cluster(String simhash, int distinctAuthors, int posts, Instant firstSeenAt, Instant lastSeenAt) {
    }

    /** @param state the stored state (PUBLISHED, REMOVED, …); {@code deleted} when the author has deleted it */
    record Member(UUID postId, UUID authorId, String state, boolean deleted, Instant createdAt) {
    }
}
