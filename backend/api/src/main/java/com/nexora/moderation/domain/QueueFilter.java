package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * The server-side filters on a queue peek ({@code GET /moderation/queues/{queueName}/cases}), validated.
 *
 * <h2>Why a filter is refused rather than ignored</h2>
 * A filter the server silently dropped would return the unfiltered queue under a heading that says it is filtered,
 * and a lead would conclude "no severity-5 cases in this queue" from a page that never looked. So every value that
 * does not parse is a {@code 400} naming the field.
 *
 * <h2>The country filter needs the PII read</h2>
 * A subject's country is personal data ({@code StaffTargetResolver.AccountFacts} withholds it from the content read
 * for exactly that reason), and a filter that returns a case is an answer about the subject's country. So
 * {@code country} additionally needs {@code users:pii:read:case}; without it the request is a {@code 403} rather than
 * an unfiltered page. Language is routing information a queue reader needs to pick up work in a language they read,
 * and needs only the queue read. Neither value is ever returned in a {@code CaseSummary}.
 *
 * @param minSeverity 1–5, or null
 * @param reason      a {@link ReportReason} name, or null
 * @param targetType  a case target type ({@code USER} normalised to {@code PROFILE}), or null
 * @param country     ISO-3166 alpha-2, upper case, or null
 * @param language    a primary language subtag, lower case, or null
 * @param only        {@code OVERDUE}, {@code ESCALATED}, or null
 */
public record QueueFilter(Integer minSeverity, String reason, String targetType, String country, String language,
                          String only) {

    public static final QueueFilter NONE = new QueueFilter(null, null, null, null, null, null);

    /** The target types a case can carry (the same set the case and report browsers accept). */
    static final Set<String> TARGET_TYPES = Set.of(
            "POST", "COMMENT", "MESSAGE", "STORY", "SHORT_VIDEO", "PROFILE", "COMMUNITY", "PAGE");

    private static final Set<String> ONLY = Set.of("OVERDUE", "ESCALATED");

    /**
     * Parses the raw query parameters.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} naming the field for a value that does not parse;
     *         {@code FORBIDDEN} for {@code country} without {@code users:pii:read:case}
     */
    public static QueueFilter parse(NexoraPrincipal viewer, Integer minSeverity, String reason, String targetType,
                                    String country, String language, String only) {
        if (minSeverity != null && (minSeverity < 1 || minSeverity > 5)) {
            throw NexoraException.validation("severity", "OUT_OF_RANGE", "Severity is 1 to 5.");
        }

        String r = null;
        if (present(reason)) {
            r = ReportReason.parse(reason.strip())
                    .map(Enum::name)
                    .orElseThrow(() -> NexoraException.validation("reason", "UNKNOWN", "Unknown report reason."));
        }

        String t = null;
        if (present(targetType)) {
            t = targetType.strip().toUpperCase(Locale.ROOT);
            if ("USER".equals(t)) {
                t = "PROFILE";
            }
            if (!TARGET_TYPES.contains(t)) {
                throw NexoraException.validation("targetType", "UNKNOWN", "Unknown target type.");
            }
        }

        String c = null;
        if (present(country)) {
            c = SubjectLocale.country(country);
            if (c == null) {
                throw NexoraException.validation("country", "INVALID",
                        "Use a two-letter ISO 3166 country code, such as IN.");
            }
            if (viewer == null || !viewer.hasPermission(Permission.USERS_PII_READ_CASE)) {
                throw new NexoraException(ErrorCode.FORBIDDEN,
                        "Filtering by the subject's country needs users:pii:read:case.");
            }
        }

        String l = null;
        if (present(language)) {
            String candidate = language.strip().toLowerCase(Locale.ROOT);
            // A bare language only. Accepting "hi-IN" and quietly comparing "hi" would make the filter look
            // regional when it is not.
            l = candidate.matches("[a-z]{2,3}") ? candidate : null;
            if (l == null) {
                throw NexoraException.validation("language", "INVALID",
                        "Use a two- or three-letter language code, such as hi.");
            }
        }

        String o = null;
        if (present(only)) {
            o = only.strip().toUpperCase(Locale.ROOT);
            if (!ONLY.contains(o)) {
                throw NexoraException.validation("only", "UNKNOWN", "Use OVERDUE or ESCALATED.");
            }
        }

        return new QueueFilter(minSeverity, r, t, c, l, o);
    }

    public boolean overdueOnly() {
        return "OVERDUE".equals(only);
    }

    public boolean escalatedOnly() {
        return "ESCALATED".equals(only);
    }

    public boolean isEmpty() {
        return equals(NONE);
    }

    /** What the cursor is bound to, so changing a filter invalidates it rather than returning a mixed page. */
    Object[] hashParts() {
        return new Object[] {minSeverity, reason, targetType, country, language, only};
    }

    /** The non-null filters, for the audit row. */
    Map<String, Object> asAuditMap() {
        Map<String, Object> out = new LinkedHashMap<>();
        if (minSeverity != null) {
            out.put("severity", minSeverity.toString());
        }
        if (reason != null) {
            out.put("reason", reason);
        }
        if (targetType != null) {
            out.put("targetType", targetType);
        }
        if (country != null) {
            out.put("country", country);
        }
        if (language != null) {
            out.put("language", language);
        }
        if (only != null) {
            out.put("only", only);
        }
        return out;
    }

    private static boolean present(String value) {
        return value != null && !value.isBlank();
    }
}
