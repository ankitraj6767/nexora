package com.nexora.communities.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the subject's own community participation and authored content. A group role does not grant the
 * subject an export of anybody else's membership, applications, internal moderation details or messages.
 */
@Component
public class CommunitiesAccountExport implements AccountExport {

    private static final List<String> OWNED = List.of(
            "id", "slug", "name", "description", "visibility", "category", "avatar_media_id", "cover_media_id",
            "member_count", "post_count", "approval_required", "post_approval_required", "member_invite_enabled",
            "created_at", "updated_at", "deleted_at");
    private static final List<String> MEMBERSHIPS = List.of(
            "community_id", "community_role", "status", "joined_at", "left_at");
    private static final List<String> REQUESTS = List.of(
            "id", "community_id", "message", "state", "created_at", "decided_at");
    // Declining an invitation is silent to its sender. The sent dataset cannot disclose the recipient's decision.
    private static final List<String> INVITES_SENT = List.of("id", "community_id", "created_at");
    private static final List<String> INVITES_RECEIVED = List.of(
            "id", "community_id", "state", "created_at", "decided_at");
    private static final List<String> ANNOUNCEMENTS = List.of(
            "id", "community_id", "body", "pinned_until", "created_at");
    private static final List<String> BANS = List.of("community_id", "created_at", "expires_at");
    private static final List<String> MODERATION_ACTIONS = List.of(
            "id", "community_id", "action", "target_type", "created_at");

    private final TableExporter exporter;

    public CommunitiesAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "communities";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        // INVITES_RECEIVED is the union of the two invite projections; the sent projection is narrower.
        return Map.of(
                "communities_community", OWNED,
                "communities_membership", MEMBERSHIPS,
                "communities_join_request", REQUESTS,
                "communities_invite", INVITES_RECEIVED,
                "communities_announcement", ANNOUNCEMENTS,
                "communities_ban", BANS,
                "communities_moderation_log", MODERATION_ACTIONS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset owned = sink.dataset("communities_owned", "Communities you own",
                "Community details and settings, aggregate counters, and creation/deletion dates for communities "
                        + "currently recorded as owned by your account.");
        exporter.exportBy("communities_community", OWNED, "owner_id", userId, "created_at", owned::row);

        Dataset memberships = sink.dataset("communities_memberships", "Your community memberships",
                "Your recorded memberships, role, membership status and join/leave dates, not a roster of other people.");
        exporter.exportBy("communities_membership", MEMBERSHIPS, "user_id", userId, "joined_at", memberships::row);

        Dataset requests = sink.dataset("communities_join_requests", "Your community join requests",
                "Applications you submitted, including the words you wrote and the decision state and date.");
        exporter.exportBy("communities_join_request", REQUESTS, "user_id", userId, "created_at", requests::row);

        Dataset sent = sink.dataset("communities_invites_sent", "Community invitations you sent",
                "Invitation records issued by your account; the recipient's identity and private response are excluded.");
        exporter.exportBy("communities_invite", INVITES_SENT, "inviter_id", userId, "created_at", sent::row);

        Dataset received = sink.dataset("communities_invites_received", "Community invitations you received",
                "Invitation records addressed to you, with your own decision status and date when present.");
        exporter.exportBy("communities_invite", INVITES_RECEIVED, "invitee_id", userId,
                "created_at", received::row);

        Dataset announcements = sink.dataset("communities_announcements", "Your community announcements",
                "Announcements you authored, their text, and when they were posted or pinned.");
        exporter.exportBy("communities_announcement", ANNOUNCEMENTS, "created_by", userId,
                "created_at", announcements::row);

        Dataset bans = sink.dataset("communities_bans_on_account", "Community bans on your account",
                "The recorded community restriction and its creation/expiry dates, without other people's notes.");
        exporter.exportBy("communities_ban", BANS, "user_id", userId, "created_at", bans::row);

        Dataset actions = sink.dataset("communities_moderation_actions", "Your community moderation actions",
                "Minimal action and time metadata for moderation actions attributed to your account, not case notes "
                        + "or the identities of other members.");
        exporter.exportBy("communities_moderation_log", MODERATION_ACTIONS, "actor_id", userId,
                "created_at", actions::row);

        sink.omit("Other community members and their applications, invitations, and announcements",
                "Ownership or moderator status does not grant an offline copy of other people's data.");
        sink.omit("Inviter, invitee and deciding moderator identities, and recipients' responses to your invitations",
                "Other people's identifiers are not needed to describe your own participation. Declined invitations "
                        + "are deliberately silent to the sender; an export must not override that choice.");
        sink.omit("Internal community safety case identifiers, ban reasons, moderation targets and private notes",
                "These may identify or disclose confidential information about another person. Your own restriction "
                        + "dates and minimal action metadata are included instead.");
        sink.omit("Shared community rules and content written by other people",
                "Shared community rules have no per-author ownership record, and other members' words belong to them.");
    }
}
