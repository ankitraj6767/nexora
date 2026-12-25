package com.nexora.notifications.domain;

import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.UnreadCounts;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Set;
import java.util.UUID;

/**
 * Badge/mark-all aggregates over precisely the same actor visibility as the tray.
 * The bounded graph snapshot is authoritative on the primary, even on a cache hit. Only its digest,
 * not the reverse block account ids, is cached alongside the number.
 */
@Service
public class NotificationUnreadCounter {
    private final NotificationRepository repository;
    private final SocialGraph graph;
    private final CachePort cache;

    public NotificationUnreadCounter(NotificationRepository repository, SocialGraph graph, CachePort cache) {
        this.repository = repository;
        this.graph = graph;
        this.cache = cache;
    }

    @Transactional
    public long cached(UUID owner) {
        Set<UUID> blocked = checkedSnapshot(owner);
        String fingerprint = fingerprint(blocked);
        var key = UnreadCounts.key(UnreadCounts.NOTIFICATIONS, owner);
        if (cache != null) {
            // Old numeric values are deserialization misses. A new or lifted block changes this digest,
            // so a previously cached aggregate never overrides the committed privacy decision.
            var hit = cache.get(CacheNamespace.UNREAD_COUNT, key, CachedCount.class)
                    .filter(value -> fingerprint.equals(value.blockFingerprint()));
            if (hit.isPresent()) return hit.get().count();
        }
        long count = count(owner, blocked);
        if (cache != null) cache.put(CacheNamespace.UNREAD_COUNT, key, new CachedCount(fingerprint, count));
        return count;
    }

    /** New primary transaction for a realtime receipt or push badge, independent of delivery work. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public long fresh(UUID owner) {
        return count(owner, checkedSnapshot(owner));
    }

    /** Invoked inside the owning mark-all transaction. No changes if an exact privacy snapshot is unavailable. */
    public int markVisibleRead(UUID owner, Instant now) {
        Set<UUID> blocked = checkedSnapshot(owner);
        return blocked.isEmpty() ? repository.markAllRead(owner, now)
                : repository.markAllReadExcluding(owner, now, blocked);
    }

    private long count(UUID owner, Set<UUID> blocked) {
        return blocked.isEmpty() ? repository.countUnread(owner) : repository.countUnreadExcluding(owner, blocked);
    }

    private Set<UUID> checkedSnapshot(UUID owner) {
        try {
            SocialGraph.BlockSnapshot snapshot = graph.blockSnapshot(owner);
            if (snapshot == null || !snapshot.complete()) {
                // A user may block without limit. When an exact bounded snapshot is unavailable we
                // cannot report an exact aggregate, but individual notification reads remain available.
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
            return snapshot.accountIds();
        } catch (NexoraException ex) {
            throw ex;
        } catch (RuntimeException ex) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                    ErrorCode.DEPENDENCY_UNAVAILABLE.defaultMessage(), ex);
        }
    }

    private static String fingerprint(Set<UUID> ids) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            ids.stream().map(UUID::toString).sorted().forEach(id ->
                    digest.update(id.getBytes(StandardCharsets.US_ASCII)));
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    public record CachedCount(String blockFingerprint, long count) {}
}
