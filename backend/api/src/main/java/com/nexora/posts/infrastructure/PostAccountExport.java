package com.nexora.posts.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports posts, drafts, attachments, mentions, hashtags, tags and bookmarks.
 *
 * <h2>Deleted posts are in the archive</h2>
 * {@code posts_post} soft-deletes, so a post the person deleted is still a row with {@code deleted_at} set — and it
 * is exported, with that column, rather than filtered out. The alternative is indefensible in both directions: if
 * we still hold it, an export that omits it misrepresents what we hold; and if the person expects it to be gone,
 * the honest way to tell them it is not is to show it to them with the date they deleted it.
 *
 * <h2>Attachments and mentions are reached through the post, not through the account</h2>
 * {@code posts_media} and {@code posts_entity} have no user column — they hang off {@code post_id}. So both are
 * exported through a subquery on {@code posts_post.author_id}, which also means a mention <em>of</em> this person
 * inside somebody else's post is not exported here. That is correct: the row records where in another person's
 * sentence the mention sits, and it is their writing.
 *
 * <h2>{@code simhash} is held back</h2>
 * It is a 64-bit near-duplicate fingerprint of the body, computed so that a wave of copy-pasted spam can be
 * clustered. The body it was computed from is in the archive, so the fingerprint adds nothing a person can use —
 * and publishing the function's output for known inputs is a small gift to anybody trying to write text that
 * evades it.
 */
@Component
public class PostAccountExport implements AccountExport {

    private static final List<String> POST_COLUMNS = List.of(
            "id", "author_id", "author_page_id", "community_id", "kind", "body", "audience",
            "reply_settings", "allow_reshare", "original_post_id", "state", "scheduled_for",
            "location_name", "location_lat", "location_lon", "feeling", "language",
            "reaction_count", "comment_count", "share_count", "impression_count",
            "edited_at", "created_at", "updated_at", "deleted_at", "archived_at",
            // V1078: a community's decision about the account holder's own post is theirs to see in an export.
            "community_removed_at", "community_removal_reason");

    private static final List<String> TEXT_RECEIPT_COLUMNS = List.of(
            "client_request_id", "post_id", "created_at", "expires_at");

    private static final List<String> MEDIA_COLUMNS = List.of("post_id", "media_asset_id", "sort_order");

    private static final List<String> ENTITY_COLUMNS = List.of(
            "id", "post_id", "kind", "offset_start", "offset_end", "target_user_id", "hashtag",
            "url", "resolved");

    private static final List<String> TAG_COLUMNS = List.of(
            "id", "post_id", "tagged_user_id", "tagged_by", "state", "created_at", "decided_at");

    private static final List<String> BOOKMARK_COLUMNS = List.of(
            "user_id", "post_id", "collection", "created_at");

    private static final List<String> DRAFT_COLUMNS = List.of(
            "id", "body", "audience", "media_ids", "community_id", "payload", "created_at", "updated_at");

    private static final List<String> HASHTAG_FOLLOW_COLUMNS = List.of("tag", "created_at");

    private static final List<String> IMPRESSION_DAILY_COLUMNS = List.of("day", "impressions");

    private final TableExporter exporter;

    public PostAccountExport(TableExporter exporter) {
        this.exporter = exporter;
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
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "posts_post", POST_COLUMNS,
                "posts_text_create_receipt", TEXT_RECEIPT_COLUMNS,
                "posts_media", MEDIA_COLUMNS,
                "posts_entity", ENTITY_COLUMNS,
                "posts_tag", TAG_COLUMNS,
                "posts_bookmark", BOOKMARK_COLUMNS,
                "posts_draft", DRAFT_COLUMNS,
                "posts_hashtag_follow", HASHTAG_FOLLOW_COLUMNS,
                "posts_impression_daily", IMPRESSION_DAILY_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset posts = sink.dataset("posts_posts",
                "Your posts",
                "Every post you wrote, oldest first, including ones you deleted — those carry a "
                        + "deleted_at date. The audience column is who you shared each one with.");
        exporter.exportBy("posts_post", POST_COLUMNS, "author_id", userId, "created_at", posts::row);

        Dataset receipts = sink.dataset("posts_text_create_receipts",
                "Recent text creation receipts",
                "Your bounded text creation correlations; the post itself appears in the posts file when retained.");
        exporter.exportBy("posts_text_create_receipt", TEXT_RECEIPT_COLUMNS, "owner_id", userId,
                "created_at", receipts::row);
        sink.omit("Text creation request and receipt fingerprints",
                "Internal integrity digests; no text or response is copied into the receipt table.");

        Dataset media = sink.dataset("posts_attachments",
                "Images attached to your posts",
                "Which image is attached to which post, and in what order. The image itself is "
                        + "listed in the media file.");
        exporter.exportByParent("posts_media", MEDIA_COLUMNS, "post_id",
                "posts_post", "id", "author_id", userId, "post_id", media::row);

        Dataset entities = sink.dataset("posts_mentions_and_hashtags",
                "Mentions, hashtags and links in your posts",
                "Where in each post's text a mention, hashtag or link sits. Only for posts you wrote.");
        exporter.exportByParent("posts_entity", ENTITY_COLUMNS, "post_id",
                "posts_post", "id", "author_id", userId, "post_id", entities::row);

        Dataset tags = sink.dataset("posts_tags",
                "Tags involving you",
                "Posts where somebody tagged you, and posts where you tagged somebody, with whether "
                        + "the tag was accepted.");
        exporter.exportByAny("posts_tag", TAG_COLUMNS, List.of("tagged_user_id", "tagged_by"),
                userId, "created_at", tags::row);

        Dataset bookmarks = sink.dataset("posts_bookmarks",
                "Posts you saved",
                "Posts you bookmarked, and the collection you filed each one under.");
        exporter.exportBy("posts_bookmark", BOOKMARK_COLUMNS, "user_id", userId, "created_at",
                bookmarks::row);

        Dataset drafts = sink.dataset("posts_drafts",
                "Unpublished drafts",
                "Posts you started and never published.");
        exporter.exportBy("posts_draft", DRAFT_COLUMNS, "author_id", userId, "created_at", drafts::row);

        Dataset hashtagFollows = sink.dataset("posts_followed_hashtags",
                "Hashtags you follow",
                "Hashtags you chose to follow.");
        exporter.exportBy("posts_hashtag_follow", HASHTAG_FOLLOW_COLUMNS, "user_id", userId, null,
                hashtagFollows::row);

        Dataset impressionDaily = sink.dataset("posts_impressions_by_day",
                "How often your posts were shown, by day",
                "Times your posts were shown to other people on each day (UTC), summed across all your posts. "
                        + "A count only: it never records who saw them.");
        exporter.exportBy("posts_impression_daily", IMPRESSION_DAILY_COLUMNS, "author_id", userId, "day",
                impressionDaily::row);

        sink.omit("The duplicate-detection fingerprint of each post",
                "It is derived from the post text, which is already here, and publishing it would help "
                        + "somebody tune spam to slip past the check.");
        sink.omit("Mentions of you inside other people's posts",
                "The record marks where in their sentence your name appears. Their writing is their "
                        + "data; the notification you received about it is in the notifications file.");
    }
}
