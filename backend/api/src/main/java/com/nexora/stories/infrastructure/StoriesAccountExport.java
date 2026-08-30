package com.nexora.stories.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the account's stories, and deliberately not the record of what it watched.
 *
 * <h2>Stories are exported even though they expired</h2>
 * The row survives its expiry — the schema keeps it for the author window and then archives it — so the
 * export can include it, and it should: a story is content the person made, and "it was ephemeral to
 * everybody else" is not a reason to withhold it from its author. The media is exported by
 * {@code media}'s own participant, which is why this carries the asset id rather than a file.
 *
 * <h2>The viewer list of the account's own stories is included; what the account watched is not</h2>
 * Two view-shaped datasets exist and only one belongs here.
 *
 * <ul>
 *   <li><b>Who watched my stories</b> is included. The author already sees it in the product, so exporting it
 *       discloses nothing new — and omitting it would make the export less complete than the app.</li>
 *   <li><b>Whose stories I watched</b> is omitted, and this is the interesting decision. It is unambiguously
 *       data about the requester, so a data-subject request has a reasonable claim on it. It is also, row for
 *       row, a list of <em>other people's</em> content and posting times — so exporting it hands over a
 *       browsing history that names third parties. The compromise taken here is the narrower one: it is
 *       omitted, and the omission is declared through {@link Sink#omit} so the person is told it exists
 *       rather than left to assume the export is everything.</li>
 * </ul>
 *
 * <p>That is a judgement call and it is recorded as one. If a legal review concludes the watch history must
 * be disclosed, the fix is to export the timestamps and the story ids without resolving the authors — which
 * is why this comment names the shape rather than only the decision.
 */
@Component
public class StoriesAccountExport implements AccountExport {

    private static final List<String> STORY_COLUMNS = List.of(
            "id", "kind", "media_asset_id", "text_body", "background", "audience",
            "view_count", "created_at", "expires_at", "archived_at", "deleted_at");

    private static final List<String> STICKER_COLUMNS = List.of(
            "id", "story_id", "kind", "payload", "position_x", "position_y");

    private final TableExporter exporter;

    public StoriesAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "stories";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "stories_story", STORY_COLUMNS,
                "stories_sticker", STICKER_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset authored = sink.dataset("stories",
                "Your stories",
                "Every story you posted, including ones that have expired. Photos and videos are in the "
                        + "media folder; this lists which asset each story used.");
        exporter.exportBy("stories_story", STORY_COLUMNS, "author_id", userId, "created_at",
                authored::row);

        Dataset stickers = sink.dataset("story_stickers",
                "Stickers on your stories",
                "The mentions, polls, tags and labels you placed on your stories, and where on the frame "
                        + "you put them.");
        exporter.exportByParent("stories_sticker", STICKER_COLUMNS, "story_id",
                "stories_story", "id", "author_id", userId, "story_id", stickers::row);

        sink.omit("Which other people's stories you watched",
                "Each row would name somebody else's story and when they posted it, so it is as much a "
                        + "record about them as about you. Who watched *your* stories is included above.");
    }
}
