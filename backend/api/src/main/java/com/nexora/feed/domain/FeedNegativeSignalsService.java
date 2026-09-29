package com.nexora.feed.domain;

import com.nexora.feed.api.FeedKind;
import com.nexora.feed.api.FeedNegativeSignals;
import com.nexora.feed.infrastructure.NegativeSignalRepository;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/** Implements {@link FeedNegativeSignals} over feed's own repository and write path. */
@Service
public class FeedNegativeSignalsService implements FeedNegativeSignals {

    private final NegativeSignalRepository signals;
    private final FeedService feed;
    private final Clock clock;

    public FeedNegativeSignalsService(NegativeSignalRepository signals, FeedService feed, Clock clock) {
        this.signals = signals;
        this.feed = feed;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> hiddenPostIds(UUID viewerId) {
        return viewerId == null ? Set.of() : Set.copyOf(signals.hiddenPostIds(viewerId));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> hiddenAuthorIds(UUID viewerId) {
        return viewerId == null ? Set.of() : Set.copyOf(signals.hiddenAuthorIds(viewerId));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> notInterestedAuthorsAmong(UUID viewerId, Collection<UUID> authorIds) {
        if (viewerId == null || authorIds == null || authorIds.isEmpty()) {
            return Set.of();
        }
        Set<UUID> out = new HashSet<>();
        for (Object[] row : signals.notInterestedCounts(viewerId, Set.copyOf(authorIds),
                clock.instant().minus(FeedService.NEGATIVE_SIGNAL_WINDOW))) {
            out.add((UUID) row[0]);
        }
        return Set.copyOf(out);
    }

    @Override
    @Transactional
    public void recordNotInterested(NexoraPrincipal viewer, UUID postId) {
        feed.recordNegativeSignal(viewer, NegativeSignalEntity.Signal.NOT_INTERESTED, postId, null,
                FeedKind.DISCOVER);
    }
}
