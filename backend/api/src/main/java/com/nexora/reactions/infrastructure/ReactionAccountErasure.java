package com.nexora.reactions.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases the reactions the account gave.
 *
 * <h2>Counters are deliberately left alone</h2>
 * {@code reactions_counter_shard} is not decremented here, and that is not an oversight. Participants must be
 * idempotent because the saga re-runs them after a crash, and a decrement is the canonical non-idempotent
 * operation — a second pass would take the count below the truth, and a count that drifts downward every time a
 * deletion is retried is worse than one that is briefly high.
 *
 * <p>The counters are eventually corrected by the drift reconciliation that already exists for exactly this class
 * of divergence, which recomputes a shard total from the rows rather than trusting the running figure. So the
 * displayed count on somebody else's post can be high for a while and then be right, which is the trade the shard
 * design was built to make.
 *
 * <h2>Reactions received are not erased here</h2>
 * A reaction row names its actor and its target. Erasing by {@code actor_id} removes every reaction this person
 * gave. Reactions that other people gave to this person's content are their rows, not this person's, and they
 * become unresolvable once the content is gone rather than remaining visible. No reaper collects them; see
 * {@code TODO.md}.
 */
@Component
public class ReactionAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public ReactionAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "reactions";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("reactions_reaction");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        return Result.of(eraser.eraseBy("reactions_reaction", "actor_id", userId));
    }
}
