package com.nexora.analytics.domain;

import com.nexora.analytics.infrastructure.ActorKeyLinkStore;
import com.nexora.platform.crypto.Hashing;
import org.springframework.stereotype.Component;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Writes the salt-rotation linkage the first time an account is seen under the active salt version.
 *
 * <h2>Why at ingest, and why it is safe to put here</h2>
 * The link has to exist before the rollups read any active-version row for the account, or that day counts the
 * person twice (once under each key). Ingest is the only place both keys can be derived — it is the only place the
 * user id is in hand — and it is where the first active-version row is written, so writing the link on the same
 * request closes the gap by construction.
 *
 * <p>The link is written <em>before</em> the events. If it fails the batch fails and the client retries (event ids
 * make the retry idempotent), which is the right trade: an analytics batch lost to a transient error is recovered,
 * a double-counted person is not detectable afterwards.
 *
 * <h2>"First time" is enforced by the database, not the cache</h2>
 * The insert is {@code ON CONFLICT DO NOTHING}, so repeated calls are harmless. The bounded in-process cache only
 * saves the round trip for an account this instance has already linked; a cold cache (restart, another instance)
 * repeats one no-op insert per account and nothing else.
 *
 * <p>Outside a transition window — only one salt configured — this does nothing at all.
 */
@Component
public class ActorKeyLinker {

    /** Accounts linked by this process. Bounded: an LRU of this many active-version keys. */
    static final int CACHE_SIZE = 50_000;

    private final ActorKeyDeriver deriver;
    private final ActorKeyLinkStore store;

    private final Set<String> linked = Collections.newSetFromMap(Collections.synchronizedMap(
            new LinkedHashMap<>(1024, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, Boolean> eldest) {
                    return size() > CACHE_SIZE;
                }
            }));

    public ActorKeyLinker(ActorKeyDeriver deriver, ActorKeyLinkStore store) {
        this.deriver = deriver;
        this.store = store;
    }

    /**
     * Ensures every transition version's key for this account links to its active-version key.
     *
     * @return how many links were newly written (0 when already linked or outside a window)
     */
    public int ensureLinked(UUID userId) {
        if (userId == null) {
            return 0;
        }
        var transition = deriver.transitionVersions();
        if (transition.isEmpty()) {
            return 0;
        }
        ActorKeyDeriver.ActorKey active = deriver.derive(userId);
        String cacheKey = active.version() + ":" + Hashing.toHex(active.key());
        if (linked.contains(cacheKey)) {
            return 0;
        }
        int written = 0;
        for (int oldVersion : transition) {
            ActorKeyDeriver.ActorKey old = deriver.deriveUnder(oldVersion, userId);
            if (store.link(old.version(), old.key(), active.version(), active.key())) {
                written++;
            }
        }
        linked.add(cacheKey);
        return written;
    }
}
