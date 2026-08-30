package com.nexora.socialgraph.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the social graph: follows in both directions, friendships, friend requests, and the account's own blocks,
 * mutes and close-friend list.
 *
 * <h2>Follows are exported in both directions; blocks and mutes are not</h2>
 * This is the one asymmetry in the whole export that is a safety decision rather than a data-minimisation one, and
 * it is worth stating plainly because it looks inconsistent.
 *
 * <p>Who follows the account is exported. That is already visible in the product on the followers list, so the
 * archive discloses nothing new.
 *
 * <p>Who has <em>blocked</em> the account is not exported, and must not be. A block is invisible by design: the
 * blocked person is not told, because being told is what turns a block into an escalation. A platform that reveals
 * the list through a data export has not built blocking — it has built a delay. So {@code socialgraph_block} is read
 * on {@code blocker_id} only, never {@code blocked_id}, and the same reasoning applies to {@code socialgraph_mute}
 * and to being on somebody else's close-friends list.
 *
 * <p>That withholding is itself a disclosure decision, so it is stated in the archive as an omission with its
 * reason, rather than left as a gap the person might read as completeness.
 *
 * <h2>Pending follow edges are exported with their state</h2>
 * {@code socialgraph_follow.state} distinguishes an accepted follow from one waiting for approval. Both are
 * exported, with the column, because a person who turned on follow approval has a queue and it is a fact about
 * their account — and a pending edge that looked identical to an accepted one in the archive would misrepresent who
 * can actually see their posts.
 */
@Component
public class GraphAccountExport implements AccountExport {

    private static final List<String> FOLLOW_COLUMNS = List.of(
            "id", "follower_id", "followee_id", "state", "created_at");

    private static final List<String> FRIENDSHIP_COLUMNS = List.of(
            "id", "user_a_id", "user_b_id", "initiated_by", "created_at");

    private static final List<String> FRIEND_REQUEST_COLUMNS = List.of(
            "id", "requester_id", "addressee_id", "state", "message", "created_at", "decided_at");

    private static final List<String> BLOCK_COLUMNS = List.of("id", "blocked_id", "created_at");

    private static final List<String> MUTE_COLUMNS = List.of(
            "id", "muted_id", "keyword", "scope", "expires_at", "created_at");

    private static final List<String> CLOSE_FRIEND_COLUMNS = List.of("target_id", "created_at");

    private final TableExporter exporter;

    public GraphAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "socialgraph";
    }

    @Override
    public int order() {
        return ORDER_GRAPH;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "socialgraph_follow", FOLLOW_COLUMNS,
                "socialgraph_friendship", FRIENDSHIP_COLUMNS,
                "socialgraph_friend_request", FRIEND_REQUEST_COLUMNS,
                "socialgraph_block", BLOCK_COLUMNS,
                "socialgraph_mute", MUTE_COLUMNS,
                "socialgraph_close_friend", CLOSE_FRIEND_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset follows = sink.dataset("socialgraph_follows",
                "Follows",
                "Every follow edge involving you, in both directions. Your own id appears as "
                        + "follower_id where you follow somebody and as followee_id where they follow you. "
                        + "A state of PENDING means the follow is waiting for approval and grants nothing "
                        + "yet.");
        exporter.exportByAny("socialgraph_follow", FOLLOW_COLUMNS,
                List.of("follower_id", "followee_id"), userId, "created_at", follows::row);

        Dataset friendships = sink.dataset("socialgraph_friendships",
                "Friendships",
                "Your accepted friendships. Each row names both people and who sent the request.");
        exporter.exportByAny("socialgraph_friendship", FRIENDSHIP_COLUMNS,
                List.of("user_a_id", "user_b_id"), userId, "created_at", friendships::row);

        Dataset requests = sink.dataset("socialgraph_friend_requests",
                "Friend requests",
                "Friend requests you sent and received, with any message and how each was decided.");
        exporter.exportByAny("socialgraph_friend_request", FRIEND_REQUEST_COLUMNS,
                List.of("requester_id", "addressee_id"), userId, "created_at", requests::row);

        Dataset blocks = sink.dataset("socialgraph_blocks_you_made",
                "Accounts you blocked",
                "The accounts you have blocked. This does not list anybody who has blocked you.");
        exporter.exportBy("socialgraph_block", BLOCK_COLUMNS, "blocker_id", userId, "created_at",
                blocks::row);

        Dataset mutes = sink.dataset("socialgraph_mutes_you_made",
                "Accounts and words you muted",
                "The accounts you muted, any muted keywords, and where the mute applies.");
        exporter.exportBy("socialgraph_mute", MUTE_COLUMNS, "muter_id", userId, "created_at", mutes::row);

        Dataset closeFriends = sink.dataset("socialgraph_close_friends",
                "Your close friends list",
                "The people you added to your close friends list.");
        exporter.exportBy("socialgraph_close_friend", CLOSE_FRIEND_COLUMNS, "owner_id", userId,
                "created_at", closeFriends::row);

        sink.omit("Anyone who has blocked, muted or restricted you",
                "A block is invisible on purpose. Telling the blocked person is what turns a block into "
                        + "an argument, and a platform that reveals the list through a data export has not "
                        + "built blocking, only delayed it.");
        sink.omit("Whose close friends list you are on",
                "That list is theirs, and it decides who sees their posts. It is not a fact about your "
                        + "account that we would disclose to you.");
    }
}
