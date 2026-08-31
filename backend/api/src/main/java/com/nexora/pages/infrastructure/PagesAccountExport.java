package com.nexora.pages.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the pages the account owns or administers, the pages it follows, and its verification requests.
 *
 * <h2>Pages it merely administers are included, and that is a judgement</h2>
 * A page an account administers but does not own is partly somebody else's asset. It is exported anyway, because
 * the row being exported is <em>the account's role on it</em> — which is unambiguously a fact about the account —
 * and because omitting it would leave somebody unable to answer "what can I still act on" from their own export.
 *
 * <p>What is not exported is the page's <em>followers</em>. A follower list is a list of other people, and a page
 * admin already sees a count rather than a roster in the product; putting the roster in an export would disclose
 * through the data-rights path what the product deliberately does not disclose through its UI.
 */
@Component
public class PagesAccountExport implements AccountExport {

    private static final List<String> PAGE_COLUMNS = List.of(
            "id", "slug", "name", "category", "description", "avatar_media_id", "cover_media_id",
            "contact_email", "contact_phone", "website_url", "cta_type", "cta_url", "state",
            "is_verified", "follower_count", "created_at", "deleted_at");

    private static final List<String> ROLE_COLUMNS = List.of(
            "page_id", "role", "granted_by", "created_at");

    private static final List<String> FOLLOWER_COLUMNS = List.of("page_id", "created_at");

    private static final List<String> VERIFICATION_COLUMNS = List.of(
            "id", "page_id", "evidence_refs", "state", "decision_note", "created_at", "decided_at");

    private final TableExporter exporter;

    public PagesAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "pages";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "pages_page", PAGE_COLUMNS,
                "pages_role", ROLE_COLUMNS,
                "pages_follower", FOLLOWER_COLUMNS,
                "pages_verification_request", VERIFICATION_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset owned = sink.dataset("pages_owned",
                "Pages you own",
                "Every page registered to your account, including any you have unpublished or deleted, with "
                        + "its details and current follower count.");
        exporter.exportBy("pages_page", PAGE_COLUMNS, "owner_user_id", userId, "created_at", owned::row);

        Dataset roleRows = sink.dataset("pages_roles",
                "Your roles on pages",
                "Pages you can act on, what you can do there, and who gave you access.");
        exporter.exportBy("pages_role", ROLE_COLUMNS, "user_id", userId, "created_at", roleRows::row);

        Dataset followed = sink.dataset("pages_followed",
                "Pages you follow",
                "Which pages you follow and when you started.");
        exporter.exportBy("pages_follower", FOLLOWER_COLUMNS, "user_id", userId, "created_at",
                followed::row);

        Dataset verifications = sink.dataset("pages_verification_requests",
                "Verification requests you made",
                "Requests for a verification badge on a page, the evidence you supplied, and the decision.");
        exporter.exportBy("pages_verification_request", VERIFICATION_COLUMNS, "requested_by", userId,
                "created_at", verifications::row);

        sink.omit("Who follows the pages you administer",
                "That is a list of other people. The product shows page admins a follower count rather than "
                        + "a roster, and an export should not disclose more than the product does.");
    }
}
