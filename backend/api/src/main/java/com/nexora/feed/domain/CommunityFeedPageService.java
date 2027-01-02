package com.nexora.feed.domain;

import com.nexora.feed.api.CommunityFeedPage;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Service;

import java.time.Clock;

/** Carries a full-precision returned visible boundary, independent of the legacy timestamp feed. */
@Service
public class CommunityFeedPageService {
    private static final String ENDPOINT = "feed.communities.page.v1";
    private final FeedService feed;
    private final SignedCursor cursors;
    private final Clock clock;

    public CommunityFeedPageService(FeedService feed, SignedCursor cursors, Clock clock) {
        this.feed = feed;
        this.cursors = cursors;
        this.clock = clock;
    }

    public CommunityFeedPage read(NexoraPrincipal viewer, String cursor, int limit) {
        String filters = SignedCursor.filterHash(CommunityFeedPage.Kind.COMMUNITIES);
        var after = cursors.decode(cursor, viewer.userId(), ENDPOINT, filters)
                .map(value -> new FeedService.ChronologicalBoundary(CursorKeys.instant(value.sortKey()), value.lastId()))
                .orElse(null);
        var slice = feed.readCommunityPage(viewer, after, limit);
        var boundary = slice.next();
        String next = boundary == null ? null : cursors.encode(new Cursor(boundary.createdAt().toString(),
                boundary.postId(), viewer.userId(), ENDPOINT, filters, clock.instant()));
        return new CommunityFeedPage(CommunityFeedPage.Kind.COMMUNITIES, slice.items(), next,
                slice.followedSharePercent(), 0);
    }
}
