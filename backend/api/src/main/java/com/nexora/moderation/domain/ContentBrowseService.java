package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentStaffListing;
import com.nexora.communities.api.CommunityStaffListing;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.infrastructure.ContentBrowseStore;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.pages.api.PageStaffListing;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.posts.api.PostStaffListing;
import com.nexora.shortvideo.api.ShortVideoStaffListing;
import com.nexora.stories.api.StoryStaffListing;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The staff content browser: every post, comment, short video, story, page or community, newest first, as metadata
 * rows — {@code GET /api/v1/moderation/content/{type}}.
 *
 * <h2>Rows are metadata; the content is one click and one audited read away</h2>
 * A row is the id, the owner and their handle, when, state, audience, kind, active safety labels, live report count
 * and the newest open case. No body, caption, text, name or media crosses the owning module's port
 * ({@code *StaffListing}), so a list cannot become a justification-free bulk read of what people wrote. Opening a row
 * is the existing snapshot lookup ({@link ModerationBrowseService#content}), which records the fields shown.
 *
 * <h2>Gated like the lookup, audited as a list read</h2>
 * The route carries the lookup's permission ({@code posts:post:read:case}) and justification header; a page and a
 * community add their own staff read ({@link StaffTargetResolver#requireTypePermission}). Messages are refused as
 * they are everywhere on this surface. Each page writes one {@code moderation.content.listed} row with the filters,
 * the count returned and the caller's justification, in the request's transaction — no content ids, because the
 * row is about what was asked, not a copy of the answer.
 *
 * <h2>Moderation facts are joined here, and filtered with a scan budget</h2>
 * State, owner and date range are applied by the owning module in SQL. "Has an open case" and "labelled" are
 * moderation's facts, so they are applied here, after the facts for a batch are fetched. Rather than fetch an
 * unbounded number of rows looking for a rare match, a filtered page scans at most {@link #SCAN_BUDGET} rows; when
 * that runs out first the page is returned short with {@code scanLimited} set and a cursor that resumes after the
 * last row scanned, so "no more matches" and "not found yet" are never confused.
 *
 * <p>Reports and cases honour the reviewer's exclusions in SQL ({@link ContentBrowseStore}): a specialist queue their
 * roles do not admit and the categories they opted out of neither count nor link.
 *
 * <h2>Short videos are keyed on their companion post</h2>
 * Users report the post a video rides on, cases are opened on it and the label sits on it, so a video row's
 * moderation facts — and its {@code caseTarget} — are the companion post's.
 *
 * <h2>Keyset only</h2>
 * {@code (created_at DESC, id DESC)}, a signed cursor bound to the viewer, this endpoint and the whole filter set
 * (the type included), carrying the full-precision timestamp ({@link CursorKeys}).
 */
@Service
public class ContentBrowseService {

    static final String ENDPOINT = "moderation.content.list";

    /** The types the browser lists, in the console's tab order. */
    public static final List<String> BROWSABLE = List.of("POST", "COMMENT", "SHORT_VIDEO", "STORY", "PAGE",
            "COMMUNITY");

    static final int DEFAULT_LIMIT = 25;
    static final int MAX_LIMIT = 100;
    /** Rows fetched per round trip while a moderation-side filter is looking for matches. */
    static final int SCAN_BATCH = 100;
    /** Rows a moderation-side filter may scan for one page before returning it short. */
    static final int SCAN_BUDGET = 500;

    private final PostStaffListing posts;
    private final CommentStaffListing comments;
    private final ShortVideoStaffListing shortVideos;
    private final StoryStaffListing stories;
    private final PageStaffListing pages;
    private final CommunityStaffListing communities;
    private final ContentBrowseStore store;
    private final SafetyLabelRepository labels;
    private final CaseService caseService;
    private final AccountDirectory accounts;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final Clock clock;

    public ContentBrowseService(PostStaffListing posts,
                                CommentStaffListing comments,
                                ShortVideoStaffListing shortVideos,
                                StoryStaffListing stories,
                                PageStaffListing pages,
                                CommunityStaffListing communities,
                                ContentBrowseStore store,
                                SafetyLabelRepository labels,
                                CaseService caseService,
                                AccountDirectory accounts,
                                AuditRecorder audit,
                                SignedCursor cursors,
                                Clock clock) {
        this.posts = posts;
        this.comments = comments;
        this.shortVideos = shortVideos;
        this.stories = stories;
        this.pages = pages;
        this.communities = communities;
        this.store = store;
        this.labels = labels;
        this.caseService = caseService;
        this.accounts = accounts;
        this.audit = audit;
        this.cursors = cursors;
        this.clock = clock;
    }

    /**
     * One page of the browser.
     *
     * @param rawType       {@code POST}, {@code COMMENT}, {@code SHORT_VIDEO}, {@code STORY}, {@code PAGE} or
     *                      {@code COMMUNITY}, any case
     * @param justification the caller's reason, from the justification header; stored on the audit row
     * @throws NexoraException {@code FORBIDDEN} for a message or a type the caller lacks the staff read for;
     *         {@code VALIDATION_FAILED} for an unknown type or state, or {@code until} not after {@code since};
     *         {@code INVALID_CURSOR} for a cursor issued to another caller, endpoint or filter set
     */
    @Transactional
    public ContentPage list(NexoraPrincipal viewer, String rawType, Filter filter, String cursor, Integer limit,
                            String justification) {
        String type = browseType(rawType);
        StaffTargetResolver.requireTypePermission(viewer, type);
        Filter f = filter == null ? Filter.NONE : filter;
        String state = state(type, f.state());
        if (f.since() != null && f.until() != null && !f.until().isAfter(f.since())) {
            throw NexoraException.validation("until", "BEFORE_SINCE", "until must be after since.");
        }
        int capped = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);

        String filterHash = SignedCursor.filterHash(type, state, f.hasOpenCase(), f.labelled(), f.authorId(),
                f.since(), f.until(), capped);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filterHash);
        Instant beforeAt = decoded.map(c -> CursorKeys.instant(CursorKeys.split(c.sortKey(), 1)[0])).orElse(null);
        UUID beforeId = decoded.map(Cursor::lastId).orElse(null);

        Set<String> deniedQueues = CaseService.queuesDeniedTo(viewer);
        Set<String> excludedReasons = caseService.excludedReasonsFor(viewer);
        boolean moderationFiltered = f.hasOpenCase() != null || f.labelled() != null;
        int batchSize = moderationFiltered ? SCAN_BATCH : capped + 1;
        int budget = moderationFiltered ? SCAN_BUDGET : capped + 1;

        List<ContentRow> matched = new ArrayList<>();
        Candidate lastScanned = null;
        int scanned = 0;
        boolean sourceExhausted = false;
        scan:
        while (scanned < budget) {
            int fetch = Math.min(batchSize, budget - scanned);
            List<Candidate> batch = fetch(type, state, f, beforeAt, beforeId, fetch);
            Facts facts = facts(deniedQueues, excludedReasons, batch);
            for (Candidate candidate : batch) {
                scanned++;
                lastScanned = candidate;
                ContentRow row = facts.apply(candidate);
                if (matches(row, f)) {
                    matched.add(row);
                    if (matched.size() > capped) {
                        break scan;
                    }
                }
            }
            if (batch.size() < fetch) {
                sourceExhausted = true;
                break;
            }
            Candidate last = batch.getLast();
            beforeAt = last.createdAt();
            beforeId = last.id();
        }

        List<ContentRow> items;
        String next = null;
        boolean scanLimited = false;
        if (matched.size() > capped) {
            items = matched.subList(0, capped);
            ContentRow last = items.getLast();
            next = encode(viewer, filterHash, last.createdAt(), last.targetId());
        } else {
            items = matched;
            if (!sourceExhausted && lastScanned != null) {
                // The budget ran out before the page filled: resume after the last row looked at, not the last match.
                scanLimited = true;
                next = encode(viewer, filterHash, lastScanned.createdAt(), lastScanned.id());
            }
        }
        List<ContentRow> withHandles = withHandles(items);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("type", type);
        putIfSet(after, "state", state);
        putIfSet(after, "hasOpenCase", f.hasOpenCase());
        putIfSet(after, "labelled", f.labelled());
        putIfSet(after, "authorId", f.authorId());
        putIfSet(after, "since", f.since());
        putIfSet(after, "until", f.until());
        after.put("page", decoded.isPresent() ? "next" : "first");
        after.put("returned", withHandles.size());
        after.put("scanned", scanned);
        audit.record(new AuditRecorder.Entry(viewer, "moderation.content.listed", null, null, f.authorId(),
                justification, Map.of(), after, ROW_FIELDS));

        return new ContentPage(type, withHandles, next, scanned, scanLimited);
    }

    // ------------------------------------------------------------------ validation

    /** The canonical browsable type. {@code MESSAGE} is a {@code 403}, via the lookup's own normalisation. */
    static String browseType(String raw) {
        String type = StaffTargetResolver.normaliseLookupType(raw);
        if (!BROWSABLE.contains(type)) {
            throw NexoraException.validation("targetType", "UNSUPPORTED",
                    "Browsable types: POST, COMMENT, SHORT_VIDEO, STORY, PAGE, COMMUNITY.");
        }
        return type;
    }

    /** The per-type states the owning module's port accepts. */
    static List<String> statesFor(String type) {
        return switch (type) {
            case "POST" -> PostStaffListing.STATES;
            case "COMMENT" -> CommentStaffListing.STATES;
            case "SHORT_VIDEO" -> ShortVideoStaffListing.STATES;
            case "STORY" -> StoryStaffListing.STATES;
            case "PAGE" -> PageStaffListing.STATES;
            case "COMMUNITY" -> CommunityStaffListing.STATES;
            default -> throw new IllegalArgumentException("Not browsable: " + type);
        };
    }

    private static String state(String type, String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String s = raw.strip().toUpperCase(Locale.ROOT);
        List<String> allowed = statesFor(type);
        if (!allowed.contains(s)) {
            throw NexoraException.validation("state", "UNKNOWN",
                    "States for %s: %s.".formatted(type, String.join(", ", allowed)));
        }
        return s;
    }

    private static boolean matches(ContentRow row, Filter f) {
        if (f.hasOpenCase() != null && f.hasOpenCase() != (row.openCase() != null)) {
            return false;
        }
        return f.labelled() == null || f.labelled() == !row.labels().isEmpty();
    }

    // ------------------------------------------------------------------ sources

    private List<Candidate> fetch(String type, String state, Filter f, Instant beforeAt, UUID beforeId, int fetch) {
        return switch (type) {
            case "POST" -> posts.staffPage(new PostStaffListing.Query(state, f.authorId(), f.since(), f.until(),
                    beforeAt, beforeId, fetch)).stream().map(r -> new Candidate(type, r.postId(), r.authorId(),
                    r.createdAt(), r.state(), r.audience(), r.kind(), null,
                    r.authorPageId() != null ? new TargetRef("PAGE", r.authorPageId())
                            : r.communityId() != null ? new TargetRef("COMMUNITY", r.communityId()) : null,
                    new TargetRef("POST", r.postId()))).toList();
            case "COMMENT" -> comments.staffPage(new CommentStaffListing.Query(state, f.authorId(), f.since(),
                    f.until(), beforeAt, beforeId, fetch)).stream().map(r -> new Candidate(type, r.commentId(),
                    r.authorId(), r.createdAt(), r.state(), null, r.parentCommentId() == null ? "TOP_LEVEL" : "REPLY",
                    null, new TargetRef("POST", r.postId()), new TargetRef("COMMENT", r.commentId()))).toList();
            case "SHORT_VIDEO" -> shortVideos.staffPage(new ShortVideoStaffListing.Query(state, f.authorId(),
                    f.since(), f.until(), beforeAt, beforeId, fetch)).stream().map(r -> {
                        TargetRef companion = r.postId() == null ? null : new TargetRef("POST", r.postId());
                        return new Candidate(type, r.itemId(), r.authorId(), r.createdAt(), r.state(), r.audience(),
                                null, null, companion,
                                companion != null ? companion : new TargetRef("SHORT_VIDEO", r.itemId()));
                    }).toList();
            case "STORY" -> stories.staffPage(new StoryStaffListing.Query(state, f.authorId(), f.since(), f.until(),
                    beforeAt, beforeId, fetch)).stream().map(r -> new Candidate(type, r.storyId(), r.authorId(),
                    r.createdAt(), r.state(), r.audience(), r.kind(), null, null,
                    new TargetRef("STORY", r.storyId()))).toList();
            case "PAGE" -> pages.staffPage(new PageStaffListing.Query(state, f.authorId(), f.since(), f.until(),
                    beforeAt, beforeId, fetch)).stream().map(r -> new Candidate(type, r.pageId(), r.ownerUserId(),
                    r.createdAt(), r.state(), null, r.verified() ? "VERIFIED" : null, r.slug(), null,
                    new TargetRef("PAGE", r.pageId()))).toList();
            case "COMMUNITY" -> communities.staffPage(new CommunityStaffListing.Query(state, f.authorId(), f.since(),
                    f.until(), beforeAt, beforeId, fetch)).stream().map(r -> new Candidate(type, r.communityId(),
                    r.ownerId(), r.createdAt(), r.state(), r.visibility(), null, r.slug(), null,
                    new TargetRef("COMMUNITY", r.communityId()))).toList();
            default -> throw new IllegalArgumentException("Not browsable: " + type);
        };
    }

    /** Labels, live report counts and open cases for a batch, one query each per moderation target type. */
    private Facts facts(Set<String> deniedQueues, Set<String> excludedReasons, List<Candidate> batch) {
        Map<String, Set<UUID>> byType = new LinkedHashMap<>();
        for (Candidate c : batch) {
            byType.computeIfAbsent(c.caseTarget().type(), k -> new LinkedHashSet<>()).add(c.caseTarget().id());
        }
        Map<TargetRef, List<String>> labelled = new HashMap<>();
        Map<TargetRef, Integer> reports = new HashMap<>();
        Map<TargetRef, ContentBrowseStore.OpenCase> open = new HashMap<>();
        for (Map.Entry<String, Set<UUID>> entry : byType.entrySet()) {
            String t = entry.getKey();
            Collection<UUID> ids = entry.getValue();
            labels.findActiveAmong(t, ids).forEach(label -> labelled
                    .computeIfAbsent(new TargetRef(t, label.getContentId()), k -> new ArrayList<>())
                    .add(label.getLabelType().name()));
            store.liveReportCounts(deniedQueues, excludedReasons, t, ids)
                    .forEach((id, n) -> reports.put(new TargetRef(t, id), n));
            store.newestOpenCases(deniedQueues, excludedReasons, t, ids)
                    .forEach((id, c) -> open.put(new TargetRef(t, id), c));
        }
        return new Facts(labelled, reports, open);
    }

    private List<ContentRow> withHandles(List<ContentRow> rows) {
        Set<UUID> owners = new LinkedHashSet<>();
        rows.forEach(r -> {
            if (r.ownerId() != null) {
                owners.add(r.ownerId());
            }
        });
        if (owners.isEmpty()) {
            return List.copyOf(rows);
        }
        Map<UUID, String> handles = new HashMap<>();
        accounts.findAllById(owners).forEach(a -> handles.put(a.userId(), a.handle()));
        return rows.stream().map(r -> r.withOwnerHandle(handles.get(r.ownerId()))).toList();
    }

    private String encode(NexoraPrincipal viewer, String filterHash, Instant at, UUID id) {
        return cursors.encode(new Cursor(CursorKeys.join(at.toString()), id, viewer.userId(), ENDPOINT, filterHash,
                clock.instant()));
    }

    private static void putIfSet(Map<String, Object> map, String key, Object value) {
        if (value != null) {
            map.put(key, value.toString());
        }
    }

    /** The row fields every listing shows, for the audit row's {@code fields_accessed}. Never a body. */
    static final List<String> ROW_FIELDS = List.of("id", "ownerId", "ownerHandle", "createdAt", "state", "audience",
            "kind", "slug", "labels", "reportCount", "openCase");

    // ------------------------------------------------------------------ types

    /**
     * The browser's filters. Every field is optional.
     *
     * @param state       one of the type's states ({@link #statesFor})
     * @param hasOpenCase true for rows with an open case the caller's queues admit, false for rows without
     * @param labelled    true for rows with an active safety label, false for rows without
     * @param authorId    the author, or for a page or community the owner
     * @param since       inclusive lower bound on creation
     * @param until       exclusive upper bound on creation
     */
    public record Filter(String state, Boolean hasOpenCase, Boolean labelled, UUID authorId, Instant since,
                         Instant until) {
        public static final Filter NONE = new Filter(null, null, null, null, null, null);
    }

    /** Where a row sits, or where its moderation facts live: a type and an id. */
    public record TargetRef(String type, UUID id) {
    }

    /** The newest open case on the row's {@code caseTarget}. */
    public record OpenCaseRef(UUID caseId, String status, int severity) {
    }

    /**
     * One row.
     *
     * @param ownerId     the author, or for a page or community its owner
     * @param ownerHandle the owner's current handle, or null when the account no longer resolves
     * @param state       the type's derived state ({@link #statesFor})
     * @param audience    a post's, story's or video's audience, or a community's visibility; null for a comment
     *                    (it inherits its post's) and a page (always public once published)
     * @param kind        a post's or story's kind; {@code TOP_LEVEL} or {@code REPLY} for a comment;
     *                    {@code VERIFIED} for a verified page
     * @param slug        a page's or community's public address; null for everything else
     * @param context     what the row sits in: a comment's post, a video's companion post, a post's page or
     *                    community
     * @param caseTarget  what reports, cases and labels about this row are keyed on, and what a staff-raised case
     *                    should be opened on — the row itself, except a short video (its companion post)
     * @param labels      active safety label types on {@code caseTarget}
     * @param reportCount live reports on {@code caseTarget} the caller's queues and opt-outs admit
     * @param openCase    the newest open case on {@code caseTarget} the caller's queues and opt-outs admit, or null
     */
    public record ContentRow(String targetType, UUID targetId, UUID ownerId, String ownerHandle, Instant createdAt,
                             String state, String audience, String kind, String slug, TargetRef context,
                             TargetRef caseTarget, List<String> labels, int reportCount, OpenCaseRef openCase) {

        ContentRow withOwnerHandle(String handle) {
            return new ContentRow(targetType, targetId, ownerId, handle, createdAt, state, audience, kind, slug,
                    context, caseTarget, labels, reportCount, openCase);
        }
    }

    /**
     * @param scanned     rows the owning module returned for this page, matched or not
     * @param scanLimited a moderation-side filter used its scan budget before the page filled; {@code nextCursor}
     *                    resumes after the last row scanned, and more matches may follow
     */
    public record ContentPage(String targetType, List<ContentRow> items, String nextCursor, int scanned,
                              boolean scanLimited) {
    }

    /** A port row, before moderation's facts. */
    private record Candidate(String type, UUID id, UUID ownerId, Instant createdAt, String state, String audience,
                             String kind, String slug, TargetRef context, TargetRef caseTarget) {
    }

    private record Facts(Map<TargetRef, List<String>> labels, Map<TargetRef, Integer> reports,
                         Map<TargetRef, ContentBrowseStore.OpenCase> open) {

        ContentRow apply(Candidate c) {
            ContentBrowseStore.OpenCase oc = open.get(c.caseTarget());
            return new ContentRow(c.type(), c.id(), c.ownerId(), null, c.createdAt(), c.state(), c.audience(),
                    c.kind(), c.slug(), c.context(), c.caseTarget(),
                    List.copyOf(labels.getOrDefault(c.caseTarget(), List.of())),
                    reports.getOrDefault(c.caseTarget(), 0),
                    oc == null ? null : new OpenCaseRef(oc.caseId(), oc.status(), oc.severity()));
        }
    }
}
