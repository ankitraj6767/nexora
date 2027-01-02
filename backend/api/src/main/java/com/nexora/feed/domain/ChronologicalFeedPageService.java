package com.nexora.feed.domain;

import com.nexora.feed.api.ChronologicalFeedPage;
import com.nexora.feed.api.FeedKind;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Service;

import java.time.Clock;

/** Carries the exact visible native boundary without changing legacy feed cursors. */
@Service
public class ChronologicalFeedPageService {
    private final FeedService feed;
    private final SignedCursor cursors;
    private final Clock clock;

    public ChronologicalFeedPageService(FeedService feed, SignedCursor cursors, Clock clock) {
        this.feed = feed;
        this.cursors = cursors;
        this.clock = clock;
    }

    public ChronologicalFeedPage read(NexoraPrincipal viewer, ChronologicalFeedPage.Kind kind,
            String cursor, int limit) {
        String endpoint = switch (kind) {
            case FOLLOWING -> "feed.following.page.v1";
            case FRIENDS -> "feed.friends.page.v1";
        };
        String filters = SignedCursor.filterHash(kind);
        var after = cursors.decode(cursor, viewer.userId(), endpoint, filters)
                .map(value -> new FeedService.ChronologicalBoundary(CursorKeys.instant(value.sortKey()), value.lastId()))
                .orElse(null);
        var slice = feed.readChronologicalPage(viewer, FeedKind.valueOf(kind.name()), after, limit);
        var boundary = slice.next();
        String next = boundary == null ? null : cursors.encode(new Cursor(boundary.createdAt().toString(),
                boundary.postId(), viewer.userId(), endpoint, filters, clock.instant()));
        return new ChronologicalFeedPage(kind, slice.items(), next, slice.followedSharePercent(), 0);
    }
}
