package com.nexora.socialgraph.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.infrastructure.FriendRequestRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.List;

/** The caller's current pending outgoing queue, independent of the legacy timestamp-only array. */
@Service
public class OutgoingFriendRequestPageService {
    private static final String ENDPOINT = "graph.friend-requests.outgoing.v1";

    private final FriendRequestRepository requests;
    private final SignedCursor cursors;
    private final Clock clock;
    private final NexoraProperties.Limits limits;

    public OutgoingFriendRequestPageService(FriendRequestRepository requests, SignedCursor cursors,
                                            Clock clock, NexoraProperties properties) {
        this.requests = requests;
        this.cursors = cursors;
        this.clock = clock;
        this.limits = properties.limits();
    }

    /**
     * One keyset page of the live queue. Decided requests leave it; newly arrived newer requests are seen on
     * refresh, not by moving backwards through an existing chain. The cursor comes only from a returned row.
     */
    @Transactional
    public Page<FriendRequestEntity> read(NexoraPrincipal actor, String cursor, int limit) {
        var owner = actor.userId();
        int size = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        String filter = SignedCursor.filterHash("OUTGOING", "PENDING");
        var after = cursors.decode(cursor, owner, ENDPOINT, filter);
        List<FriendRequestEntity> fetched = after.isEmpty()
                ? requests.findOutgoingKeysetFirst(owner, size + 1)
                : requests.findOutgoingKeysetAfter(owner, CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), size + 1);
        if (fetched.size() <= size) {
            return Page.last(fetched);
        }
        List<FriendRequestEntity> rows = fetched.subList(0, size);
        var tail = rows.getLast();
        String next = cursors.encode(new Cursor(tail.getCreatedAt().toString(), tail.getId(),
                owner, ENDPOINT, filter, clock.instant()));
        return Page.of(rows, next);
    }
}
