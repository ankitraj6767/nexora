package com.nexora.socialgraph.domain;

import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.List;
import java.util.UUID;

/** Reads keyword mutes for the {@link MutedKeywords} port. Expiry is applied in the query. */
@Service
public class MutedKeywordService implements MutedKeywords {

    private static final List<String> CONTENT_SCOPES =
            List.of(MuteEntity.Scope.ALL.name(), MuteEntity.Scope.FEED.name());
    private static final List<String> NOTIFICATION_SCOPES =
            List.of(MuteEntity.Scope.ALL.name(), MuteEntity.Scope.NOTIFICATIONS.name());

    private final MuteRepository mutes;
    private final Clock clock;

    public MutedKeywordService(MuteRepository mutes, Clock clock) {
        this.mutes = mutes;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public MutedKeywordMatcher matcherFor(UUID userId, Surface surface) {
        if (userId == null || surface == null) {
            return MutedKeywordMatcher.NONE;
        }
        List<String> keywords = mutes.findActiveKeywordsIn(userId,
                surface == Surface.CONTENT ? CONTENT_SCOPES : NOTIFICATION_SCOPES,
                clock.instant(), Limit.of(MutedKeywordMatcher.MAX_KEYWORDS));
        return MutedKeywordMatcher.of(keywords);
    }
}
