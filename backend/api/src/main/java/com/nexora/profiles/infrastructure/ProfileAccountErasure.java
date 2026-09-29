package com.nexora.profiles.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases the profile: bio, avatar reference, links, badges and inferred interests.
 *
 * <h2>Interests are inferred data and go without asking</h2>
 * {@code profiles_interest} is partly built from behaviour rather than stated by the person, which makes it the
 * category most likely to be forgotten in an erasure and the category a person is most surprised to learn exists.
 * It is the same personal data as a bio they typed; the fact that we derived it rather than being told it makes no
 * difference to whose it is.
 *
 * <p>{@code profiles_interest_topic} is reference data — the topic taxonomy itself — and is not touched. Deleting
 * a topic because one person was interested in it would break it for everybody.
 */
@Component
public class ProfileAccountErasure implements AccountErasure {

    private final TableEraser eraser;
    /** The profile hot cache: the erased bio and avatar must not keep being served from it for the TTL. */
    private final com.nexora.profiles.domain.ProfileCache cache;

    public ProfileAccountErasure(TableEraser eraser) {
        this(eraser, com.nexora.profiles.domain.ProfileCache.uncached());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ProfileAccountErasure(TableEraser eraser, com.nexora.profiles.domain.ProfileCache cache) {
        this.eraser = eraser;
        this.cache = cache;
    }

    @Override
    public String participantName() {
        return "profiles";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("profiles_profile", "profiles_link", "profiles_badge", "profiles_interest");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("profiles_link", "user_id", userId);
        removed += eraser.eraseBy("profiles_badge", "user_id", userId);
        removed += eraser.eraseBy("profiles_interest", "user_id", userId);
        removed += eraser.eraseBy("profiles_profile", "user_id", userId);
        // Loud: the saga retries a failed step, which is better than erased data outliving the erasure in Redis.
        cache.evict(userId);
        return Result.of(removed);
    }
}
