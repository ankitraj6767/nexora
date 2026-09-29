package com.nexora.profiles.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the profile: bio, pronouns, location text, links, workplace, education, verification.
 *
 * <p>{@code search_vector} is held back and is the clearest case in the whole export of a column that is ours
 * rather than theirs. It is a {@code tsvector} — the lexemes and positions PostgreSQL derives from the bio and
 * display name so that full-text search works. Every word in it came from a field that is already exported in its
 * original form, so it adds no information, and its rendering ({@code 'bio':3 'the':1}) is unreadable. Exporting
 * it would make the archive look thorough and be no more complete.
 */
@Component
public class ProfileAccountExport implements AccountExport {

    private static final List<String> PROFILE_COLUMNS = List.of(
            "user_id", "bio", "pronouns", "location_text", "website_url", "avatar_media_id",
            "cover_media_id", "avatar_blurhash", "workplace", "education", "is_verified",
            "verified_at", "show_birth_year", "created_at", "updated_at");

    private static final List<String> LINK_COLUMNS = List.of(
            "id", "label", "url", "sort_order", "verified_at", "created_at");

    private static final List<String> INTEREST_COLUMNS = List.of("key", "category", "source", "created_at");

    /**
     * The interests with the topic's key rather than its id. The id is a random per-database uuid that means
     * nothing outside this installation; the key is what the person chose.
     */
    private static final String INTERESTS_SQL = """
            SELECT t.key, t.category, i.source, i.created_at
              FROM profiles_interest i
              JOIN profiles_interest_topic t ON t.id = i.topic_id
             WHERE i.user_id = ?
             ORDER BY t.sort_order, t.key
            """;

    private final TableExporter exporter;

    public ProfileAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "profiles";
    }

    @Override
    public int order() {
        return ORDER_IDENTITY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "profiles_profile", PROFILE_COLUMNS,
                "profiles_link", LINK_COLUMNS,
                "profiles_interest", List.of("topic_id", "source", "created_at"));
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset profile = sink.dataset("profiles_profile",
                "Your profile",
                "Your bio, pronouns, location, workplace, education, verification status and whether "
                        + "your birthday shows the year. Your date of birth is in the account record. "
                        + "The avatar and cover fields hold the identifier of the image, which you can "
                        + "match against the media list.");
        exporter.exportBy("profiles_profile", PROFILE_COLUMNS, "user_id", userId, null, profile::row);

        Dataset links = sink.dataset("profiles_links",
                "Links on your profile",
                "The links you added to your profile, in the order you arranged them.");
        exporter.exportBy("profiles_link", LINK_COLUMNS, "user_id", userId, "sort_order", links::row);

        Dataset interests = sink.dataset("profiles_interests",
                "Your interests",
                "The topics you chose, which shape what the feed and suggestions show you. Nobody else can "
                        + "see them.");
        exporter.exportQuery(INTERESTS_SQL, INTEREST_COLUMNS, new Object[] {userId}, interests::row);

        sink.omit("The search index built from your profile",
                "It is derived word-for-word from the bio and name already in this archive, and holds "
                        + "nothing extra.");
    }
}
