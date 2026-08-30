package com.nexora.feed.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases the account's timeline, and its posts from everybody else's.
 *
 * <h2>Erasing by author matters as much as erasing by owner</h2>
 * A timeline entry names the person whose feed it is and the person who wrote the post. Removing only the rows
 * where the account owns the feed would leave its posts fanned out into thousands of other people's timelines,
 * pointing at post rows that no longer exist. Those entries do not render — the post is gone — but they are a
 * record of what the erased account published, sitting in a table, and the feed would keep serving pages with
 * holes in them.
 *
 * <h2>Negative signals are the account's own judgements</h2>
 * {@code feed_negative_signal} records "not interested in this" and "show me less from this author". Both
 * directions go: the signals this account gave are its data, and signals other people gave <em>about</em> this
 * account stop meaning anything once the author is gone.
 */
@Component
public class FeedAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public FeedAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "feed";
    }

    @Override
    public int order() {
        return ORDER_DERIVED;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "feed_timeline_entry",
                "feed_pull_author",
                "feed_seen_marker",
                "feed_negative_signal");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseByAny("feed_timeline_entry", List.of("user_id", "author_id"), userId);
        removed += eraser.eraseByAny("feed_pull_author", List.of("user_id", "author_id"), userId);
        removed += eraser.eraseByAny("feed_negative_signal", List.of("user_id", "author_id"), userId);
        removed += eraser.eraseBy("feed_seen_marker", "user_id", userId);
        return Result.of(removed);
    }
}
