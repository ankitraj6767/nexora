package com.nexora.shortvideo.infrastructure;

import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.persistence.TableEraser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases the account's short videos, its watch telemetry and its resume points.
 *
 * <h2>The companion posts are not deleted here</h2>
 * Every short video has a post, and {@code posts}' own erasure participant removes it. Deleting it from this
 * participant as well would be a second module writing {@code posts_post}, which
 * {@code MODULE_BOUNDARIES.md} rule 1 forbids — and would make the coverage report disagree with itself about
 * who owns the table.
 *
 * <p>The ordering that makes that safe: both participants are in {@code ORDER_CONTENT}, and within a band the
 * order is arbitrary and must not matter. It does not here, because neither participant reads the other's rows.
 *
 * <h2>Watch telemetry goes in both directions</h2>
 * Rows the account produced by watching other people's videos are deleted by {@code viewer_id}; rows other
 * people produced watching <em>this</em> account's videos go with the videos, by nothing — the table has no
 * foreign key, deliberately, because it is append-only and a cascade on the highest-volume table in the product
 * would make deleting a video an unbounded write.
 *
 * <p>So those rows are left, and this is stated as a retention rather than hidden: they name an item id that no
 * longer resolves and a viewer who is not this account. They carry no reference to the erased account at all
 * once its videos are gone, so they are not personal data about it — but the honest description is "left", not
 * "removed", and the reaper is what eventually takes them.
 */
@Component
public class ShortVideoAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(ShortVideoAccountErasure.class);

    private final TableEraser eraser;

    public ShortVideoAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "shortvideo";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("shortvideo_item", "shortvideo_watch_event", "shortvideo_progress");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // What the account watched, in both tables. The more sensitive half: a watch row is a record of one
        // person's attention and it names them.
        removed += eraser.eraseBy("shortvideo_watch_event", "viewer_id", userId);
        removed += eraser.eraseBy("shortvideo_progress", "viewer_id", userId);

        // Its own videos.
        removed += eraser.eraseBy("shortvideo_item", "author_id", userId);

        log.info("Short video erasure removed {} row(s) for {}", removed, userId);
        return Result.of(removed, List.of());
    }
}
