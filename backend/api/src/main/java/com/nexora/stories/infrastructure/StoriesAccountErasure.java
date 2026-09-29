package com.nexora.stories.infrastructure;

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
 * Erases the account's stories and the record of what it watched.
 *
 * <h2>Both directions, and the second is the one people forget</h2>
 * Deleting somebody's stories is obvious. Deleting the rows saying <em>they watched somebody else's</em> is
 * less so, and it is the more sensitive half: a view row is a record of one person's attention, held by
 * default in the author's surface, and it names the watcher. An erasure that removed only authored content
 * would leave every story author able to see an erased account in their viewer list forever.
 *
 * <p>The consequence is that view counts on other people's stories drop, and that is correct rather than
 * unfortunate — the count is recomputed from the view table by {@code StoryRepository#recountViews}, so it
 * simply becomes accurate again. It is not recomputed here: the counts belong to stories this account does
 * not own, and walking every story an erased account ever watched to update a denormalised integer would be
 * unbounded work inside a deletion transaction. They converge on the next view of each story, and a count
 * that is briefly one too high is not a disclosure.
 *
 * <h2>Idempotent</h2>
 * Nothing here increments or decrements. Every statement is a delete keyed by the account, so a second pass
 * removes zero rows.
 */
@Component
public class StoriesAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(StoriesAccountErasure.class);

    private final TableEraser eraser;

    public StoriesAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "stories";
    }

    /** Content the account authored, in the same band as posts and comments. */
    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("stories_story", "stories_view", "stories_sticker",
                "stories_highlight", "stories_highlight_item", "stories_poll_vote");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // Views first, in both roles. The watcher rows are deleted by viewer_id; the rows recording who
        // watched *this* account's stories go with the stories themselves, by cascade.
        removed += eraser.eraseBy("stories_view", "viewer_id", userId);
        // Poll votes the account cast on other people's stories, by voter. Votes *on* this account's polls go
        // with its stories by cascade, like the view rows.
        removed += eraser.eraseBy("stories_poll_vote", "voter_id", userId);
        // Highlights before stories: stories_highlight_item cascades from both sides, and deleting the
        // highlights first means the cover_story_id SET NULL never fires on rows about to go anyway.
        removed += eraser.eraseBy("stories_highlight", "owner_id", userId);

        // Stickers are not deleted by user id — they have none. They cascade from stories_story, which is why
        // the story delete comes last and why stories_sticker is nevertheless declared as covered: it is
        // erased by this participant, just not by its own statement, and a coverage report that did not know
        // that would name it as a gap.
        removed += eraser.eraseBy("stories_story", "author_id", userId);

        log.info("Stories erasure removed {} row(s) for {}", removed, userId);
        return Result.of(removed, List.of());
    }
}
