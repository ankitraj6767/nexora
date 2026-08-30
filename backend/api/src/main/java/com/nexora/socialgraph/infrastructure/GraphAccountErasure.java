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
 * <h2>Counters are dropped, not decremented</h2>
 * {@code socialgraph_counter} for this account is deleted outright, which is trivially idempotent. The counters
 * belonging to <em>other</em> accounts are left alone for the reason set out in {@code ReactionAccountErasure}: a
 * decrement run twice is worse than a figure that is briefly high, and drift reconciliation already exists to
 * recompute a total from the edges.
 *
 * <p>The consequence is visible and worth stating plainly: for a while after somebody deletes their account, the
 * people they followed show a follower count one too high. That is the correct trade — the alternative is a count
 * that walks downward on every retry of a deletion.
 */
@Component
public class GraphAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public GraphAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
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
                "socialgraph_follow_churn");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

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

        return Result.of(removed);
    }
}
