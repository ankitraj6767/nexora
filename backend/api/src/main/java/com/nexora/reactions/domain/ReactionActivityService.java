package com.nexora.reactions.domain;

import com.nexora.reactions.api.ReactionActivity;
import com.nexora.reactions.infrastructure.ReactionActivityStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/** Implements {@link ReactionActivity}: counts only, for a post set the caller has already authorized. */
@Service
public class ReactionActivityService implements ReactionActivity {

    private final ReactionActivityStore store;

    public ReactionActivityService(ReactionActivityStore store) {
        this.store = store;
    }

    @Override
    @Transactional(readOnly = true)
    public Map<LocalDate, Long> dailyOnPosts(Collection<UUID> postIds, LocalDate from, LocalDate to) {
        if (postIds == null || postIds.isEmpty() || to.isBefore(from)) {
            return Map.of();
        }
        return Map.copyOf(store.dailyOnPosts(postIds, from, to));
    }
}
