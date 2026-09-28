package com.nexora.socialgraph.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases every graph edge touching the account.
 *
 * <h2>Both sides of every edge</h2>
 * A follow names a follower and a followee; a block names a blocker and a blocked. Erasing only the column where
 * the account is the actor would leave every edge pointing <em>at</em> it, and those rows are not harmless
 * remnants — a surviving block row is a record that a specific named person blocked the erased account, and a
 * surviving follow row is a record that they followed them. The relationship is data about both people, and the
 * one asking to be erased gets it removed.
 *
 * <h2>Counterparties' counters are decremented, exactly once</h2>
 * {@code socialgraph_counter} for this account is deleted outright. The counters of the <em>other</em> accounts —
 * everybody the erased account followed, was followed by, or was friends with — are decremented by the same
 * statement that deletes the edges ({@link GraphCounterStore#eraseFollowEdges},
 * {@link GraphCounterStore#eraseFriendships}): the decrement is computed from the rows the {@code DELETE …
 * RETURNING} actually removed. That is what makes it safe under the saga's retries, which was the reason this class
 * used to leave those counters alone ("a decrement run twice is worse than a figure that is briefly high"): a
 * retry finds no edges, so it removes nothing and decrements nothing. The follower count of somebody the deleted
 * account followed is now right immediately rather than one too high until a repair.
 */
@Component
public class GraphAccountErasure implements AccountErasure {

    private final TableEraser eraser;
    private final GraphCounterStore counters;

    public GraphAccountErasure(TableEraser eraser, GraphCounterStore counters) {
        this.eraser = eraser;
        this.counters = counters;
    }

    @Override
    public String participantName() {
        return "socialgraph";
    }

    @Override
    public int order() {
        return ORDER_DERIVED;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "socialgraph_follow",
                "socialgraph_friend_request",
                "socialgraph_friendship",
                "socialgraph_close_friend",
                "socialgraph_block",
                "socialgraph_mute",
                "socialgraph_restrict",
                "socialgraph_interaction_limit",
                "socialgraph_counter",
                "socialgraph_counter_drift",
                "socialgraph_follow_churn",
                "socialgraph_invite",
                "socialgraph_invite_redemption",
                "socialgraph_follower_daily");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // Edges first, through the counter-aware deletes; the generic erasers below then find nothing left in
        // these two tables and remain as the coverage guarantee.
        removed += counters.eraseFollowEdges(userId);
        removed += counters.eraseFriendships(userId);
        removed += eraser.eraseByAny("socialgraph_follow", List.of("follower_id", "followee_id"), userId);
        removed += eraser.eraseByAny("socialgraph_follow_churn",
                List.of("follower_id", "followee_id"), userId);
        removed += eraser.eraseByAny("socialgraph_friend_request",
                List.of("requester_id", "addressee_id"), userId);
        removed += eraser.eraseByAny("socialgraph_friendship", List.of("user_a_id", "user_b_id"), userId);
        removed += eraser.eraseByAny("socialgraph_close_friend", List.of("owner_id", "target_id"), userId);
        removed += eraser.eraseByAny("socialgraph_block", List.of("blocker_id", "blocked_id"), userId);
        removed += eraser.eraseByAny("socialgraph_mute", List.of("muter_id", "muted_id"), userId);
        removed += eraser.eraseByAny("socialgraph_restrict", List.of("owner_id", "target_id"), userId);

        removed += eraser.eraseBy("socialgraph_interaction_limit", "user_id", userId);
        removed += eraser.eraseBy("socialgraph_counter", "user_id", userId);
        removed += eraser.eraseBy("socialgraph_counter_drift", "user_id", userId);
        // Redemptions either side first (as invitee, or on one of the person's links), then the links themselves.
        removed += eraser.eraseByAny("socialgraph_invite_redemption", List.of("invitee_id", "inviter_id"), userId);
        removed += eraser.eraseBy("socialgraph_invite", "inviter_id", userId);

        return Result.of(removed);
    }
}
