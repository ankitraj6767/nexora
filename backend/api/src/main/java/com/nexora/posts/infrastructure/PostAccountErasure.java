package com.nexora.posts.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases posts, drafts, bookmarks, votes and tags.
 *
 * <h2>Most of this table list is handled by the database</h2>
 * {@code posts_media}, {@code posts_entity}, {@code posts_tag}, {@code posts_poll}, {@code posts_bookmark} and
 * {@code posts_custom_audience_member} all carry {@code post_id … ON DELETE CASCADE}, and
 * {@code posts_poll_option} and {@code posts_poll_vote} cascade from {@code posts_poll}. Deleting the post rows
 * therefore takes the dependent rows with them, in one statement, inside the same transaction.
 *
 * <p>They are still named in {@link #tablesCovered()} — because the coverage audit asks "does anything erase this
 * table", and "the database does, transitively" is a correct answer that the audit cannot work out for itself.
 * Leaving them out would produce a report claiming eight uncovered tables, and a report with eight false alarms
 * in it is a report nobody reads.
 *
 * <h2>A mention of the deleted account inside somebody else's post is nulled, not deleted</h2>
 * {@code posts_entity} records where in a body a mention sits. Deleting the row would corrupt another person's
 * post — the text would still say {@code @handle} with nothing marking it — and keeping the id would leave their
 * post pointing at somebody who asked to be erased. Clearing {@code target_user_id} removes the link to the
 * person and leaves their writing exactly as they wrote it.
 *
 * <h2>What this participant does not do</h2>
 * Reactions and comments on the erased posts are not removed here; they belong to other modules and are erased by
 * their own participants for the <em>author</em>, not for the content. A reaction by a third party on a
 * now-deleted post is a row that resolves to nothing on every read path — it is not the deleted person's data, but
 * it is a leftover, and no orphan reaper exists to collect it. Recorded in {@code TODO.md} rather than pretended
 * away.
 */
@Component
public class PostAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public PostAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "posts";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "posts_post",
                "posts_text_create_receipt",
                "posts_media",
                "posts_entity",
                "posts_tag",
                "posts_poll",
                "posts_poll_option",
                "posts_poll_vote",
                "posts_bookmark",
                "posts_draft",
                "posts_hashtag_follow",
                "posts_custom_audience_member",
                "posts_community_pin",
                "posts_impression_daily");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // Their bounded private text-create correlations, including those whose post has since been removed.
        removed += eraser.eraseBy("posts_text_create_receipt", "owner_id", userId);

        // Their own content. Cascades through media, entities, tags, polls, bookmarks and audience members.
        removed += eraser.eraseBy("posts_post", "author_id", userId);
        removed += eraser.eraseBy("posts_draft", "author_id", userId);
        // The per-day impression counts over their posts (V1071). Keyed by them, so it goes with the posts.
        removed += eraser.eraseBy("posts_impression_daily", "author_id", userId);

        // Their traces on other people's content.
        removed += eraser.eraseBy("posts_bookmark", "user_id", userId);
        removed += eraser.eraseBy("posts_hashtag_follow", "user_id", userId);
        removed += eraser.eraseBy("posts_poll_vote", "voter_id", userId);
        removed += eraser.eraseBy("posts_custom_audience_member", "user_id", userId);

        // Tags naming them, and tags they applied to others. Both are a record of this person.
        removed += eraser.eraseByAny("posts_tag", List.of("tagged_user_id", "tagged_by"), userId);

        // Mentions of them in other people's posts: unlink rather than delete. See the class comment.
        removed += eraser.nullifyBy("posts_entity", "target_user_id", userId);

        // Pins they placed as a community moderator (V1063): the pin is the community's, so it stays and only the
        // attribution goes. Pins on their own posts cascade with posts_post above.
        removed += eraser.nullifyBy("posts_community_pin", "pinned_by", userId);

        return Result.of(removed);
    }
}
