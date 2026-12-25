package com.nexora.admin.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.infrastructure.AnnouncementStore;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Platform announcements: staff CRUD and the viewer feed.
 *
 * <h2>Targeting</h2>
 * {@code target} holds three optional lists — {@code platforms} (android, ios, web, admin), {@code countries}
 * (ISO-3166 alpha-2) and {@code locales} (a language like {@code hi} or a tag like {@code en-IN}; {@code hi} matches
 * {@code hi-IN}). An absent or empty list matches everybody; the lists combine with AND. A viewer with no known
 * country never matches a country-targeted announcement — a country-specific legal notice shown to the wrong country
 * is worse than one not shown.
 *
 * <h2>Lifecycle</h2>
 * An announcement is live from {@code startsAt} until {@code endsAt} (open-ended when null) unless withdrawn.
 * Withdrawal is a soft delete: what the platform told people stays on the record. {@code CRITICAL} announcements are
 * never dismissible (also a CHECK in V1036).
 */
@Service
public class AnnouncementService {

    private static final Logger log = LoggerFactory.getLogger(AnnouncementService.class);

    private static final String ENDPOINT = "admin.announcements.list";
    private static final Set<String> SEVERITIES = Set.of("INFO", "WARNING", "CRITICAL");
    private static final Set<String> PLATFORMS = Set.of("android", "ios", "web", "admin");
    private static final Set<String> STATUSES = Set.of("ACTIVE", "SCHEDULED", "ENDED", "WITHDRAWN");
    private static final int VIEWER_LIMIT = 20;
    private static final Duration MAX_WINDOW = Duration.ofDays(366);

    private final AnnouncementStore store;
    private final AccountDirectory accounts;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final ObjectMapper json;
    private final Clock clock;

    public AnnouncementService(AnnouncementStore store, AccountDirectory accounts, AuditRecorder audit,
                               SignedCursor cursors, ObjectMapper json, Clock clock) {
        this.store = store;
        this.accounts = accounts;
        this.audit = audit;
        this.cursors = cursors;
        this.json = json;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ staff

    @Transactional(readOnly = true)
    public Page<StaffView> list(NexoraPrincipal viewer, String status, String cursor, int limit) {
        String normalised = status == null || status.isBlank() ? null : status.strip().toUpperCase(Locale.ROOT);
        if (normalised != null && !STATUSES.contains(normalised)) {
            throw NexoraException.validation("status", "UNKNOWN", "Status is ACTIVE, SCHEDULED, ENDED or WITHDRAWN.");
        }
        int capped = Math.clamp(limit, 1, 100);
        String filter = SignedCursor.filterHash(normalised);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        Instant now = clock.instant();
        List<AnnouncementStore.Row> rows = store.list(normalised, now,
                decoded.map(Cursor::sortKeyAsInstant).orElse(null), decoded.map(Cursor::lastId).orElse(null),
                capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            AnnouncementStore.Row last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(last.createdAt(), last.id(), viewer.userId(), ENDPOINT, filter,
                    now));
        }
        return Page.of(rows.stream().map(row -> staffView(row, now, false)).toList(), next);
    }

    @Transactional(readOnly = true)
    public StaffView read(UUID id) {
        return staffView(require(id), clock.instant(), true);
    }

    @Transactional
    public StaffView create(NexoraPrincipal actor, Draft draft) {
        Instant now = clock.instant();
        Draft valid = validate(draft, now);
        UUID id = Uuid7.generate();
        store.insert(new AnnouncementStore.Row(id, valid.title(), valid.body(), valid.severity(),
                toJson(valid.target()), valid.startsAt(), valid.endsAt(), valid.dismissible(), actor.userId(), now,
                now, actor.userId(), null));
        audit.record(AuditRecorder.Entry.write(actor, "admin.announcement.created", "ANNOUNCEMENT", id, null,
                valid.title(), Map.of(), stateOf(valid)));
        log.info("Announcement {} ({}) created by {}", id, valid.severity(), actor.userId());
        return read(id);
    }

    @Transactional
    public StaffView update(NexoraPrincipal actor, UUID id, Draft patch) {
        AnnouncementStore.Row existing = store.findForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (existing.withdrawnAt() != null) {
            throw new NexoraException(ErrorCode.CONFLICT, "A withdrawn announcement can't be edited.");
        }
        Instant now = clock.instant();
        Draft merged = new Draft(
                patch.title() != null ? patch.title() : existing.title(),
                patch.body() != null ? patch.body() : existing.body(),
                patch.severity() != null ? patch.severity() : existing.severity(),
                patch.target() != null ? patch.target() : fromJson(existing.targetJson()),
                patch.startsAt() != null ? patch.startsAt() : existing.startsAt(),
                patch.clearEndsAt() ? null : patch.endsAt() != null ? patch.endsAt() : existing.endsAt(),
                false,
                patch.dismissible() != null ? patch.dismissible() : existing.dismissible());
        Draft valid = validate(merged, null);
        if (!store.update(new AnnouncementStore.Row(id, valid.title(), valid.body(), valid.severity(),
                toJson(valid.target()), valid.startsAt(), valid.endsAt(), valid.dismissible(), existing.createdBy(),
                existing.createdAt(), now, actor.userId(), null))) {
            throw new NexoraException(ErrorCode.CONFLICT, "A withdrawn announcement can't be edited.");
        }
        audit.record(AuditRecorder.Entry.write(actor, "admin.announcement.updated", "ANNOUNCEMENT", id, null,
                valid.title(), stateOf(draftOf(existing)), stateOf(valid)));
        return read(id);
    }

    @Transactional
    public void withdraw(NexoraPrincipal actor, UUID id, String reason) {
        AnnouncementStore.Row existing = store.findForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (existing.withdrawnAt() != null) {
            return;
        }
        if (!store.withdraw(id, actor.userId(), clock.instant())) {
            return;
        }
        audit.record(AuditRecorder.Entry.write(actor, "admin.announcement.withdrawn", "ANNOUNCEMENT", id, null,
                reason, Map.of("withdrawn", false), Map.of("withdrawn", true)));
    }

    // ------------------------------------------------------------------ viewer

    /**
     * Live announcements for this viewer, most severe first.
     *
     * @param viewer   null when anonymous: platform- and locale-targeted announcements only, nothing dismissed
     * @param platform from {@code X-Nexora-Platform}
     * @param locale   the viewer's locale when signed in, else the request's
     */
    @Transactional(readOnly = true)
    public List<ViewerView> forViewer(NexoraPrincipal viewer, String platform, String locale) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String country = null;
        String effectiveLocale = locale;
        if (viewerId != null) {
            Optional<AccountDirectory.Account> account = accounts.findById(viewerId);
            if (account.isPresent()) {
                country = account.get().countryCode();
                if (account.get().locale() != null) {
                    effectiveLocale = account.get().locale();
                }
            }
        }
        Instant now = clock.instant();
        List<ViewerView> out = new ArrayList<>();
        for (AnnouncementStore.Row row : store.live(viewerId, now, 100)) {
            if (matches(fromJson(row.targetJson()), platform, country, effectiveLocale)) {
                out.add(new ViewerView(row.id(), row.title(), row.body(), row.severity(), row.dismissible(),
                        row.startsAt(), row.endsAt()));
            }
        }
        out.sort(Comparator.comparingInt((ViewerView v) -> severityRank(v.severity())).reversed()
                .thenComparing(ViewerView::startsAt, Comparator.reverseOrder()));
        return out.size() > VIEWER_LIMIT ? List.copyOf(out.subList(0, VIEWER_LIMIT)) : List.copyOf(out);
    }

    /** Dismisses for this viewer. Idempotent. {@code 404} for an announcement they are not being shown. */
    @Transactional
    public void dismiss(NexoraPrincipal viewer, UUID id, String platform, String locale) {
        AnnouncementStore.Row row = store.find(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        Instant now = clock.instant();
        boolean live = row.withdrawnAt() == null && !row.startsAt().isAfter(now)
                && (row.endsAt() == null || row.endsAt().isAfter(now));
        if (!live) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        if (!row.dismissible()) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE, "This notice can't be dismissed.");
        }
        store.dismiss(id, viewer.userId(), now);
    }

    /** The targeting rule. Package-visible for tests. */
    static boolean matches(Target target, String platform, String country, String locale) {
        if (target == null) {
            return true;
        }
        if (!target.platforms().isEmpty()
                && (platform == null || !target.platforms().contains(platform.toLowerCase(Locale.ROOT)))) {
            return false;
        }
        if (!target.countries().isEmpty()
                && (country == null || !target.countries().contains(country.toUpperCase(Locale.ROOT)))) {
            return false;
        }
        if (!target.locales().isEmpty()) {
            if (locale == null) {
                return false;
            }
            String viewerLocale = locale.replace('_', '-').toLowerCase(Locale.ROOT);
            boolean any = false;
            for (String wanted : target.locales()) {
                String w = wanted.toLowerCase(Locale.ROOT);
                if (viewerLocale.equals(w) || viewerLocale.startsWith(w + "-")) {
                    any = true;
                    break;
                }
            }
            return any;
        }
        return true;
    }

    // ------------------------------------------------------------------ validation

    private Draft validate(Draft draft, Instant createdNow) {
        String title = draft.title() == null ? "" : draft.title().strip();
        String body = draft.body() == null ? "" : draft.body().strip();
        if (title.isEmpty() || title.length() > 200) {
            throw NexoraException.validation("title", "LENGTH", "A title is 1 to 200 characters.");
        }
        if (body.isEmpty() || body.length() > 2000) {
            throw NexoraException.validation("body", "LENGTH", "The body is 1 to 2000 characters.");
        }
        String severity = draft.severity() == null ? "INFO" : draft.severity().strip().toUpperCase(Locale.ROOT);
        if (!SEVERITIES.contains(severity)) {
            throw NexoraException.validation("severity", "UNKNOWN", "Severity is INFO, WARNING or CRITICAL.");
        }
        Instant startsAt = draft.startsAt() != null ? draft.startsAt() : createdNow != null ? createdNow : clock.instant();
        Instant endsAt = draft.endsAt();
        if (endsAt != null && !endsAt.isAfter(startsAt)) {
            throw NexoraException.validation("endsAt", "BEFORE_START", "The end has to be after the start.");
        }
        if (endsAt != null && Duration.between(startsAt, endsAt).compareTo(MAX_WINDOW) > 0) {
            throw NexoraException.validation("endsAt", "TOO_LONG", "An announcement can run for at most a year.");
        }
        boolean dismissible = draft.dismissible() == null || draft.dismissible();
        if ("CRITICAL".equals(severity) && dismissible) {
            if (draft.dismissible() != null) {
                throw NexoraException.validation("dismissible", "CRITICAL_NOT_DISMISSIBLE",
                        "A critical announcement can't be dismissible.");
            }
            dismissible = false;
        }
        return new Draft(title, body, severity, normaliseTarget(draft.target()), startsAt, endsAt, false, dismissible);
    }

    private static Target normaliseTarget(Target target) {
        if (target == null) {
            return Target.EVERYONE;
        }
        List<String> platforms = new ArrayList<>();
        for (String p : target.platforms()) {
            String v = p == null ? "" : p.strip().toLowerCase(Locale.ROOT);
            if (!PLATFORMS.contains(v)) {
                throw NexoraException.validation("target.platforms", "UNKNOWN", "Platforms are android, ios, web, admin.");
            }
            platforms.add(v);
        }
        List<String> countries = new ArrayList<>();
        for (String c : target.countries()) {
            String v = c == null ? "" : c.strip().toUpperCase(Locale.ROOT);
            if (v.length() != 2 || !v.chars().allMatch(ch -> ch >= 'A' && ch <= 'Z')) {
                throw NexoraException.validation("target.countries", "INVALID", "Countries are ISO-3166 alpha-2 codes.");
            }
            countries.add(v);
        }
        List<String> locales = new ArrayList<>();
        for (String l : target.locales()) {
            String v = l == null ? "" : l.strip().replace('_', '-');
            if (v.isEmpty() || v.length() > 10) {
                throw NexoraException.validation("target.locales", "INVALID", "Locales are tags like hi or en-IN.");
            }
            locales.add(v);
        }
        if (platforms.size() > 4 || countries.size() > 250 || locales.size() > 50) {
            throw NexoraException.validation("target", "TOO_MANY", "Too many targeting values.");
        }
        return new Target(platforms.stream().distinct().toList(), countries.stream().distinct().toList(),
                locales.stream().distinct().toList());
    }

    private AnnouncementStore.Row require(UUID id) {
        return store.find(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    private StaffView staffView(AnnouncementStore.Row row, Instant now, boolean withCounts) {
        String status = row.withdrawnAt() != null ? "WITHDRAWN"
                : row.startsAt().isAfter(now) ? "SCHEDULED"
                : row.endsAt() != null && !row.endsAt().isAfter(now) ? "ENDED" : "ACTIVE";
        return new StaffView(row.id(), row.title(), row.body(), row.severity(), fromJson(row.targetJson()),
                row.startsAt(), row.endsAt(), row.dismissible(), status, row.createdBy(), row.createdAt(),
                row.updatedAt(), row.updatedBy(), row.withdrawnAt(), withCounts ? store.dismissals(row.id()) : null);
    }

    private Draft draftOf(AnnouncementStore.Row row) {
        return new Draft(row.title(), row.body(), row.severity(), fromJson(row.targetJson()), row.startsAt(),
                row.endsAt(), false, row.dismissible());
    }

    private static Map<String, Object> stateOf(Draft d) {
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("severity", d.severity());
        state.put("startsAt", d.startsAt() == null ? "" : d.startsAt().toString());
        state.put("endsAt", d.endsAt() == null ? "" : d.endsAt().toString());
        state.put("dismissible", d.dismissible());
        state.put("platforms", d.target() == null ? List.of() : d.target().platforms());
        state.put("countries", d.target() == null ? List.of() : d.target().countries());
        state.put("locales", d.target() == null ? List.of() : d.target().locales());
        return state;
    }

    private static int severityRank(String severity) {
        return switch (severity) {
            case "CRITICAL" -> 2;
            case "WARNING" -> 1;
            default -> 0;
        };
    }

    private String toJson(Target target) {
        try {
            return json.writeValueAsString(target == null ? Target.EVERYONE : target);
        } catch (JsonProcessingException e) {
            return "{}";
        }
    }

    private Target fromJson(String raw) {
        if (raw == null || raw.isBlank()) {
            return Target.EVERYONE;
        }
        try {
            return json.readValue(raw, Target.class);
        } catch (JsonProcessingException e) {
            return Target.EVERYONE;
        }
    }

    // ------------------------------------------------------------------ types

    /** Empty lists mean "everyone". */
    public record Target(List<String> platforms, List<String> countries, List<String> locales) {
        public static final Target EVERYONE = new Target(List.of(), List.of(), List.of());

        public Target {
            platforms = platforms == null ? List.of() : List.copyOf(platforms);
            countries = countries == null ? List.of() : List.copyOf(countries);
            locales = locales == null ? List.of() : List.copyOf(locales);
        }
    }

    /** A create, or a partial update (null means "unchanged"; {@code clearEndsAt} removes the end). */
    public record Draft(String title, String body, String severity, Target target, Instant startsAt, Instant endsAt,
                        boolean clearEndsAt, Boolean dismissible) {
    }

    /** @param dismissals how many viewers dismissed it; only on the single read */
    public record StaffView(UUID id, String title, String body, String severity, Target target, Instant startsAt,
                            Instant endsAt, boolean dismissible, String status, UUID createdBy, Instant createdAt,
                            Instant updatedAt, UUID updatedBy, Instant withdrawnAt, Long dismissals) {
    }

    public record ViewerView(UUID id, String title, String body, String severity, boolean dismissible,
                             Instant startsAt, Instant endsAt) {
    }
}
