package com.nexora.shortvideo.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the account's short videos and its resume points, and not the raw watch stream.
 *
 * <h2>Resume points are in; the event stream is not</h2>
 * A resume point is one row per video saying where the person stopped — small, legible, and unambiguously about
 * them. The event stream is dozens of rows per video recording quarter-marks, skips and rebuffers, and exporting
 * it would hand somebody tens of thousands of rows describing every scroll they ever made. It is also, row for
 * row, a list of other people's videos and when they were watched.
 *
 * <p>The omission is declared rather than silent, so the person is told the data exists. If a legal review
 * concludes it must be disclosed, the shape to export is the aggregate — "you watched 412 videos in this period"
 * — rather than the raw rows, and this comment names that so the next person does not have to rediscover it.
 */
@Component
public class ShortVideoAccountExport implements AccountExport {

    private static final List<String> ITEM_COLUMNS = List.of(
            "id", "post_id", "media_asset_id", "cover_media_id", "caption", "duration_ms",
            "audience", "view_count", "completion_count", "replay_count", "created_at", "deleted_at");

    private static final List<String> PROGRESS_COLUMNS = List.of(
            "item_id", "position_ms", "updated_at");

    private final TableExporter exporter;

    public ShortVideoAccountExport(TableExporter exporter) {
        this.exporter = exporter;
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
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "shortvideo_item", ITEM_COLUMNS,
                "shortvideo_progress", PROGRESS_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset published = sink.dataset("shortvideo_published",
                "Your short videos",
                "Every short video you published, its caption, how long it is, and how many times it was "
                        + "watched, completed and replayed. The video files are in the media folder.");
        exporter.exportBy("shortvideo_item", ITEM_COLUMNS, "author_id", userId, "created_at",
                published::row);

        Dataset resume = sink.dataset("shortvideo_resume_points",
                "Where you left off",
                "For videos you did not finish, the position we saved so you could resume on another "
                        + "device.");
        exporter.exportBy("shortvideo_progress", PROGRESS_COLUMNS, "viewer_id", userId, "updated_at",
                resume::row);

        sink.omit("The detailed record of how you watched each video",
                "Tens of thousands of rows recording every quarter-mark, skip and buffering pause. Each row "
                        + "also names somebody else's video, so it is as much a record about them. What you "
                        + "did not finish is included above.");
    }
}
