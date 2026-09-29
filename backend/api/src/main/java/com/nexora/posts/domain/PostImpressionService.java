package com.nexora.posts.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.posts.api.PostImpressionSink;
import com.nexora.posts.infrastructure.PostImpressionStore;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.ByteBuffer;
import java.time.Clock;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Implements {@link PostImpressionSink}: turns a batch of newly counted (viewer, post) impressions into counter
 * increments and sketch updates.
 *
 * <h2>What is counted</h2>
 * One impression per viewer per post per batch, where the caller ({@code feed}) has already deduplicated on the
 * seen-marker key. Two things are dropped: ids that are not a live post (the impression endpoint records whatever
 * ids a client reports, deliberately ungated — see {@code FeedService.recordImpressions}), and the author seeing
 * their own post, which is not reach.
 *
 * <p>What is <em>not</em> filtered is whether the viewer could see the post. Gating every marker would be a privacy
 * evaluation per impression on a background path, to stop a viewer adding at most one to a post's count per week.
 * The count is "times this post was reported shown", and that is the claim insights make about it.
 *
 * <h2>Viewer ids never persist</h2>
 * Each viewer id is reduced to a keyed 64-bit hash (HMAC-SHA256 under the server's data-encryption key, domain
 * separated) and folded into the post's {@link ViewerSketch}. Neither the id nor the hash is stored. Rotating the
 * key makes returning viewers look new to existing sketches, so the unique count can over-read after a rotation;
 * that is the price of the sketch not being testable from a database dump.
 */
@Service
public class PostImpressionService implements PostImpressionSink {

    private final PostImpressionStore store;
    private final String key;
    private final Clock clock;

    @Autowired
    public PostImpressionService(PostImpressionStore store, NexoraProperties properties, Clock clock) {
        this(store, "nexora-viewer-sketch-v1:" + properties.secrets().dataEncryptionKey().reveal(), clock);
    }

    PostImpressionService(PostImpressionStore store, String key, Clock clock) {
        this.store = store;
        this.key = key;
        this.clock = clock;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Applied record(Collection<Impressions> batch) {
        if (batch == null || batch.isEmpty()) {
            return Applied.NONE;
        }
        // Merge duplicates of one post within the batch; viewers are distinct per post.
        Map<UUID, Set<UUID>> byPost = new LinkedHashMap<>();
        for (Impressions entry : batch) {
            if (entry == null || entry.postId() == null) {
                continue;
            }
            Set<UUID> viewers = byPost.computeIfAbsent(entry.postId(), id -> new LinkedHashSet<>());
            for (UUID viewer : entry.viewerIds()) {
                if (viewer != null) {
                    viewers.add(viewer);
                }
            }
        }
        if (byPost.isEmpty()) {
            return Applied.NONE;
        }

        Map<UUID, UUID> authors = store.authorsOf(byPost.keySet());
        Map<UUID, byte[]> stored = store.lockSketches(authors.keySet());

        long counted = 0;
        long ignored = 0;
        List<PostImpressionStore.Update> updates = new ArrayList<>(authors.size());
        Map<UUID, Long> byAuthor = new LinkedHashMap<>();
        for (Map.Entry<UUID, Set<UUID>> entry : byPost.entrySet()) {
            UUID postId = entry.getKey();
            UUID author = authors.get(postId);
            if (author == null) {
                ignored += entry.getValue().size();
                continue;
            }
            ViewerSketch sketch = ViewerSketch.fromBytes(stored.get(postId));
            long add = 0;
            for (UUID viewer : entry.getValue()) {
                if (viewer.equals(author)) {
                    ignored++;
                    continue;
                }
                sketch.add(viewerHash(viewer));
                add++;
            }
            if (add == 0) {
                continue;
            }
            counted += add;
            updates.add(new PostImpressionStore.Update(postId, add, sketch.toBytes(), sketch.estimate()));
            byAuthor.merge(author, add, Long::sum);
        }
        java.time.Instant now = clock.instant();
        store.apply(updates, now);
        // The per-author daily counter (V1071), in the same transaction, so it cannot disagree with impression_count.
        store.addAuthorDaily(byAuthor, now);
        return new Applied(updates.size(), counted, ignored);
    }

    /** The keyed 64-bit hash a viewer contributes to a sketch. Package-private for the test. */
    long viewerHash(UUID viewer) {
        byte[] mac = Hashing.hmacSha256(key, viewer.toString());
        return ByteBuffer.wrap(mac, 0, Long.BYTES).getLong();
    }
}
