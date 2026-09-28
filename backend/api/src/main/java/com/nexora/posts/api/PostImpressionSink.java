package com.nexora.posts.api;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

/**
 * Where counted impressions land: {@code posts_post.impression_count} and the unique-viewer estimate.
 *
 * <h2>Why this lives in {@code posts} and is called by {@code feed}</h2>
 * {@code feed} owns the impression markers ({@code feed_seen_marker}) and already depends on {@code posts}, so the
 * direction that keeps the graph acyclic is {@code feed → posts}: feed aggregates what it recorded and pushes the
 * result here. The reverse — posts reading feed's markers — would need a {@code posts → feed} edge and would close
 * a cycle.
 *
 * <h2>Contract</h2>
 * <ul>
 *   <li>Must be called inside the caller's transaction ({@code Propagation.MANDATORY}). The caller advances its own
 *       watermark in the same transaction, and that pairing is what makes the count idempotent across a crash: the
 *       increments and the watermark commit together or not at all.</li>
 *   <li>Not idempotent on its own. Calling it twice with the same batch counts the impressions twice; exactly-once
 *       is the caller's watermark, not this method.</li>
 *   <li>Ids of posts that do not exist (a client may report any id) and views by the post's own author are ignored.
 *       Neither is an error.</li>
 *   <li>Viewer ids are used only to update a keyed-hash sketch and are never stored or returned.</li>
 * </ul>
 */
public interface PostImpressionSink {

    /**
     * Counts one batch.
     *
     * @param batch one entry per post; {@code viewerIds} are the distinct viewers newly shown that post in this batch
     * @return what was applied, for the caller's log line and metric
     */
    Applied record(Collection<Impressions> batch);

    /**
     * Newly counted impressions of one post.
     *
     * @param viewerIds distinct viewers in this batch. Each is one impression
     */
    record Impressions(UUID postId, List<UUID> viewerIds) {
        public Impressions {
            viewerIds = viewerIds == null ? List.of() : List.copyOf(viewerIds);
        }
    }

    /**
     * @param posts       posts whose counters changed
     * @param impressions impressions added across them
     * @param ignored     impressions dropped: unknown post, or the author viewing their own post
     */
    record Applied(int posts, long impressions, long ignored) {
        public static final Applied NONE = new Applied(0, 0, 0);
    }
}
