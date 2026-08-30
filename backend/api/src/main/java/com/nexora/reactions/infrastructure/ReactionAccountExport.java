package com.nexora.reactions.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports every reaction the account has left.
 *
 * <p>Reactions <em>received</em> are not a dataset here, and the reason is not squeamishness about volume. A
 * reaction row names the person who left it, so a file of "who liked your posts" is a file of other people's
 * activity — and unlike a reply, the product deliberately shows it only as a count and a partial list. Exporting the
 * full set would disclose more than the product does, which is the wrong direction for a mechanism whose purpose is
 * to show what we hold about <em>the requester</em>. The counts are on each post in the posts file.
 */
@Component
public class ReactionAccountExport implements AccountExport {

    private static final List<String> REACTION_COLUMNS = List.of(
            "id", "target_type", "target_id", "reaction_type", "created_at");

    private final TableExporter exporter;

    public ReactionAccountExport(TableExporter exporter) {
        this.exporter = exporter;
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
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("reactions_reaction", REACTION_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset reactions = sink.dataset("reactions_given",
                "Reactions you left",
                "Every reaction you left, on what, and when. target_type says whether it was a post, "
                        + "a comment or a message.");
        exporter.exportBy("reactions_reaction", REACTION_COLUMNS, "actor_id", userId, "created_at",
                reactions::row);

        sink.omit("Who reacted to your posts",
                "Each of those records is somebody else's action. The product shows you a count and a "
                        + "partial list, and an export that named everybody would disclose more than the "
                        + "product does. The totals are on each post.");
    }
}
