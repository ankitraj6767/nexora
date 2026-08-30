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
            "id", "post_id", "author_id", "parent_comment_id", "root_comment_id", "depth", "body",
            "reaction_count", "reply_count", "state", "hidden_at", "pinned_at",
            "created_at", "updated_at", "edited_at", "deleted_at");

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
                        + "and parent_comment_id which comment it replied to. A hidden_at date means the "
                        + "post's author hid it; a deleted_at date means it was deleted.");
        exporter.exportBy("comments_comment", COMMENT_COLUMNS, "author_id", userId, "created_at",
                comments::row);

        sink.omit("Replies other people wrote to you",
                "Their words are their data. You were told about each one, and those notifications are "
                        + "in the notifications file.");
    }
}
