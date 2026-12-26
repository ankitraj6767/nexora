package com.nexora.comments.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the comments and replies the account wrote.
 *
 * <p>{@code hidden_at} is exported deliberately. It is set when a post's author hides a comment, and a person whose
 * comment was hidden is entitled to know that it was — they cannot see it in the product, which is the whole point
 * of the feature, so the export is the only place the fact is available to them. Omitting it would leave somebody
 * looking at a comment in their archive that they cannot find on the post and no explanation for why.
 *
 * <p>Replies <em>to</em> the account are not here. A reply is its author's writing; the notification the account
 * received about it is in the notifications file, and the thread is readable in the product.
 */
@Component
public class CommentAccountExport implements AccountExport {

    private static final List<String> COMMENT_COLUMNS = List.of(
            "id", "post_id", "author_id", "parent_comment_id", "root_comment_id", "depth", "body", "gif_media_id",
            "reaction_count", "reply_count", "state", "hidden_at", "pinned_at",
            "created_at", "updated_at", "edited_at", "deleted_at");

    // Only the subject's own row is disclosed. A missing root's opaque id is not a retained
    // relationship we should reconstruct after that ancestor was erased.
    private static final String COMMENT_SQL = """
            SELECT c.id, c.post_id, c.author_id, c.parent_comment_id,
                   CASE WHEN r.id IS NOT NULL THEN c.root_comment_id ELSE NULL END AS root_comment_id,
                   c.depth, c.body, c.gif_media_id, c.reaction_count, c.reply_count, c.state, c.hidden_at, c.pinned_at,
                   c.created_at, c.updated_at, c.edited_at, c.deleted_at
              FROM comments_comment c
              LEFT JOIN comments_comment r ON r.id = c.root_comment_id AND r.post_id = c.post_id
             WHERE c.author_id = ?
             ORDER BY c.created_at, c.id
            """;

    private final TableExporter exporter;

    public CommentAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "comments";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("comments_comment", COMMENT_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset comments = sink.dataset("comments_comments",
                "Your comments and replies",
                "Every comment and reply you wrote, oldest first. post_id says which post it was on "
                        + "and parent_comment_id which comment it replied to, if still present. A missing parent or "
                        + "root may mean an ancestor was erased; your reply is retained but withheld from ordinary "
                        + "thread readers. An absent ancestor is not reconstructed. gif_media_id identifies an own "
                        + "GIF originally attached to your comment, if present. A hidden_at date means the "
                        + "post's author hid it; a deleted_at date means it was deleted.");
        exporter.exportQuery(COMMENT_SQL, COMMENT_COLUMNS, new Object[]{userId}, comments::row);

        sink.omit("Replies other people wrote to you",
                "Their words are their data. You were told about each one, and those notifications are "
                        + "in the notifications file.");
    }
}
