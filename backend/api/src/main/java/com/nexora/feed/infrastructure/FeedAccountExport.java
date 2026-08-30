package com.nexora.feed.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports what the account told the feed: what it hid, muted at the topic level, and which posts it was shown.
 *
 * <h2>Why {@code feed} exports anything at all</h2>
 * The obvious answer is that it should not: a timeline is a cache of other people's posts, and a cache is not a
 * record of a person. That reasoning covers {@code feed_timeline_entry} and {@code feed_pull_author}, and both are
 * omitted on exactly those grounds.
 *
 * <p>It does not cover the other two tables, and the difference is worth being precise about.
 * {@code feed_negative_signal} is a record of things this person actively did — hid a post, said they were not
 * interested in a topic, reported seeing too much of an author. {@code feed_seen_marker} is a record of what they
 * looked at. Both are behavioural data about an identified person, held to shape what they are shown next. The
 * configuration comment on {@code seenMarkerRetention} already calls it a privacy control rather than a tuning knob,
 * which is an admission that it is personal data; an export that omitted it would be inconsistent with the
 * platform's own description of what it is.
 *
 * <h2>The impression log can be the largest dataset in the archive</h2>
 * One row per rendered card. It is bounded only by the seven-day retention, so a heavy user produces tens of
 * thousands of rows and this dataset can be bigger than everything else combined. That is a reason to be careful
 * about the archive ceiling, not a reason to withhold it: "we kept a list of everything you looked at and decided it
 * was too long to show you" is not a defensible position.
 */
@Component
public class FeedAccountExport implements AccountExport {

    private static final List<String> NEGATIVE_SIGNAL_COLUMNS = List.of(
            "id", "signal", "post_id", "author_id", "topic_key", "feed_kind", "created_at");

    private static final List<String> SEEN_MARKER_COLUMNS = List.of("post_id", "seen_at");

    private final TableExporter exporter;

    public FeedAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "feed";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "feed_negative_signal", NEGATIVE_SIGNAL_COLUMNS,
                "feed_seen_marker", SEEN_MARKER_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset signals = sink.dataset("feed_things_you_hid",
                "Feedback you gave your feed",
                "Posts you hid, topics you said you were not interested in, and authors you asked to see "
                        + "less of. This is what we use to decide what not to show you.");
        exporter.exportBy("feed_negative_signal", NEGATIVE_SIGNAL_COLUMNS, "user_id", userId,
                "created_at", signals::row);

        Dataset seen = sink.dataset("feed_posts_shown_to_you",
                "Posts your feed showed you",
                "Which posts appeared in your feed and when. We keep this for a short period so the same "
                        + "post is not shown to you repeatedly; it is deleted after seven days, so this is "
                        + "the last week rather than your whole history.");
        exporter.exportBy("feed_seen_marker", SEEN_MARKER_COLUMNS, "user_id", userId, "seen_at",
                seen::row);

        sink.omit("Your assembled feed",
                "Your timeline is a working list of other people's posts, rebuilt from who you follow. "
                        + "It is a cache rather than a record of you, and every post in it is exported by "
                        + "whoever wrote it, not by us.");
    }
}
