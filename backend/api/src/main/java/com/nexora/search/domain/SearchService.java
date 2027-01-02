package com.nexora.search.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.search.api.SearchResults;
import com.nexora.search.infrastructure.QueryLogRepository;
import com.nexora.search.infrastructure.RecentQueryRepository;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import com.nexora.search.infrastructure.TrendingRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.SignedCursor;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Search.
 *
 * <h2>The index is a candidate generator, never an authorization decision</h2>
 * This is the single most important property of this class, and the one that is easiest to lose. Every query
 * runs in two stages: the index produces candidates cheaply, then the <b>same</b>
 * {@link VisibilityEvaluator} that gates every other read runs over them. There is no fast path that trusts
 * {@code search_document.audience}, because that column is a projection built from events and can be up to
 * a drain interval behind — so a post whose audience was narrowed a second ago, or an account that was
 * blocked a second ago, is still in the index with the old value.
 *
 * <p>If search ever decided visibility from its own columns it would become the one surface where a privacy
 * change does not apply, which is exactly the "I made my account private and I'm still in search" complaint.
 * {@code PRIVACY_MODEL.md} §2.1 requires one evaluator; this module consumes it rather than reimplementing a
 * cheaper approximation.
 *
 * <h2>Over-fetch, then filter</h2>
 * Because the gate drops rows after the query, asking the index for exactly one page produces a short page
 * whenever anything is filtered. So each query asks for a multiple of the page size and truncates after
 * gating. That multiple is a guess about how much is typically hidden, and it is honest about being one:
 * when the filtered set still comes up short the page is short, rather than the service looping until it
 * fills — a loop would turn one slow query into an unbounded number of them for a viewer who has blocked a
 * lot of accounts.
 *
 * <h2>Discoverability is applied at query time</h2>
 * {@code PROFILE_SEARCHABILITY} decides whether an account may be <em>found</em>, and it is checked here
 * rather than at index time. Indexing only searchable accounts looks equivalent and is not: a person who
 * turns the setting on would stay unfindable until something re-indexed them, and — much worse — a person
 * who turns it off would stay findable until the same happened.
 */
@Service
public class SearchService {

    private static final Logger log = LoggerFactory.getLogger(SearchService.class);

    /**
     * Shortest query we will run.
     *
     * <p>One and two-character queries match a large fraction of the index, so they cost the most and mean
     * the least. Two is also the point below which a prefix match stops narrowing anything: "a" matches
     * every handle beginning with a.
     */
    private static final int MIN_QUERY_LENGTH = 2;

    private static final int MAX_QUERY_LENGTH = 200;

    /**
     * How many index candidates to fetch per requested result.
     *
     * <p>Four. Chosen because the common filtered cases — a blocked account, a non-discoverable profile, a
     * post whose audience excludes the viewer — remove a minority of matches, and over-fetching by 4x
     * absorbs that without materially increasing query cost. A larger multiple would mostly waste work on
     * queries where nothing is filtered, which is most of them.
     */
    private static final int CANDIDATE_MULTIPLIER = 4;

    /** Recent searches kept per person. A list nobody scrolls does not need to be longer. */
    private static final int RECENT_QUERIES_KEPT = 20;

    private final SearchDocumentRepository documents;
    private final RecentQueryRepository recentQueries;
    private final QueryLogRepository queryLog;
    private final TrendingRepository trending;
    private final PrivacyDecisionService privacy;
    private final VisibilityEvaluator evaluator;
    private final AccountDirectory accounts;
    private final SocialGraph socialGraph;
    private final com.nexora.moderation.api.ContentSafety contentSafety;
    private final PostAccess posts;
    private final ProfileDirectory profiles;
    private final RateLimiter rateLimiter;
    private final Clock clock;
    private final NexoraProperties.Limits limits;
    private final SignedCursor cursors;
    /** Fed by every index query; read by {@code /meta/status}. Null only for the legacy constructor. */
    private final SearchHealth health;
    /** The trending cache ({@code CacheNamespace.TRENDING}); null means uncached. */
    private final com.nexora.platform.cache.CachePort cache;
    /** Suggest's index read and its fallback each get one of these; null runs them inline (legacy constructor). */
    private final org.springframework.transaction.support.TransactionTemplate readOnlyTransaction;

    /** Cursor endpoint ids. A post-search cursor cannot continue a video search, and vice versa. */
    static final String ENDPOINT_POSTS = "search.posts";
    static final String ENDPOINT_VIDEOS = "search.videos";

    /** The keyset's "no previous row" id on a first page. Never compared: {@code :first} short-circuits. */
    private static final String NO_ID = "00000000-0000-0000-0000-000000000000";

    public SearchService(SearchDocumentRepository documents,
                         RecentQueryRepository recentQueries,
                         QueryLogRepository queryLog,
                         TrendingRepository trending,
                         PrivacyDecisionService privacy,
                         VisibilityEvaluator evaluator,
                         AccountDirectory accounts,
                         SocialGraph socialGraph,
                         com.nexora.moderation.api.ContentSafety contentSafety,
                         PostAccess posts,
                         ProfileDirectory profiles,
                         RateLimiter rateLimiter,
                         Clock clock,
                         NexoraProperties properties,
                         SignedCursor cursors) {
        this(documents, recentQueries, queryLog, trending, privacy, evaluator, accounts, socialGraph, contentSafety,
                posts, profiles, rateLimiter, clock, properties, cursors, null, null, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public SearchService(SearchDocumentRepository documents,
                         RecentQueryRepository recentQueries,
                         QueryLogRepository queryLog,
                         TrendingRepository trending,
                         PrivacyDecisionService privacy,
                         VisibilityEvaluator evaluator,
                         AccountDirectory accounts,
                         SocialGraph socialGraph,
                         com.nexora.moderation.api.ContentSafety contentSafety,
                         PostAccess posts,
                         ProfileDirectory profiles,
                         RateLimiter rateLimiter,
                         Clock clock,
                         NexoraProperties properties,
                         SignedCursor cursors,
                         SearchHealth health,
                         com.nexora.platform.cache.CachePort cache,
                         org.springframework.transaction.PlatformTransactionManager transactions) {
        this.health = health;
        this.cache = cache;
        if (transactions == null) {
            this.readOnlyTransaction = null;
        } else {
            this.readOnlyTransaction = new org.springframework.transaction.support.TransactionTemplate(transactions);
            this.readOnlyTransaction.setReadOnly(true);
        }
        this.documents = documents;
        this.recentQueries = recentQueries;
        this.queryLog = queryLog;
        this.trending = trending;
        this.privacy = privacy;
        this.evaluator = evaluator;
        this.accounts = accounts;
        this.socialGraph = socialGraph;
        this.contentSafety = contentSafety;
        this.posts = posts;
        this.profiles = profiles;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
        this.limits = properties.limits();
        this.cursors = cursors;
    }

    // ------------------------------------------------------------------ people

    /**
     * Searches people.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a query below the minimum length,
     *         {@code RATE_LIMITED} when the search budget is exhausted
     */
    @Transactional
    public SearchResults searchUsers(NexoraPrincipal viewer, String rawQuery, int limit) {
        return searchUsers(viewer, rawQuery, limit, SearchFilters.PeopleFilters.defaults());
    }

    /**
     * Searches people, optionally only verified profiles and/or only creator or business accounts.
     *
     * <p>The filters narrow the candidate set index-side ({@code verified}, {@code account_kind}); the profile
     * gate and {@code PROFILE_SEARCHABILITY} then run on every survivor exactly as for an unfiltered search. So
     * creator search is people search with a narrower candidate set, not a second discovery surface with its own
     * rules — an account that has opted out of being found is absent from both.
     *
     * <h2>Typo fallback</h2>
     * When the primary query (word match, handle prefix, handle similarity) yields no candidates, the display name
     * is tried by trigram similarity as well. Only then: see {@link SearchDocumentRepository#searchUsersFuzzy}.
     */
    @Transactional
    public SearchResults searchUsers(NexoraPrincipal viewer, String rawQuery, int limit,
                                     SearchFilters.PeopleFilters filters) {
        String term = normalise(rawQuery);
        int pageSize = cappedPageSize(limit);
        long startedAt = System.nanoTime();

        consumeBudget(viewer);

        List<SearchDocumentEntity> candidates = index(() -> documents.searchUsers(
                term,
                likePrefix(term),
                // The viewer is excluded from their own people-search results. Somebody searching for a
                // person is not looking for themselves, and their own account is otherwise the top hit for
                // their own name.
                viewerIdOrNull(viewer),
                filters.verifiedOnly(),
                filters.kind().name(),
                pageSize * CANDIDATE_MULTIPLIER));
        List<SearchResults.Hit> hits = gateUsers(viewer, candidates, pageSize + 1, term, false);
        if (hits.isEmpty() && com.nexora.platform.text.LinearScanner.codePointLength(term) >= 3) {
            // Fuzzy results match name/handle only. They can safely recover an identity match whose
            // primary document was withheld because its old bio could have influenced a text match.
            candidates = index(() -> documents.searchUsersFuzzy(term, viewerIdOrNull(viewer),
                    filters.verifiedOnly(), filters.kind().name(), pageSize * CANDIDATE_MULTIPLIER));
            hits = gateUsers(viewer, candidates, pageSize + 1, term, true);
        }
        SearchResults results = page(hits, pageSize);

        recordQuery(viewer, term,
                filters.kind() == SearchFilters.PeopleFilters.Kind.ANY ? "USERS" : "CREATORS",
                results.results().size(), startedAt);
        return results;
    }

    /** The ranked snapshot and current membership recheck use the same primary/fuzzy predicates. */
    List<SearchDocumentEntity> peopleSnapshotCandidates(NexoraPrincipal viewer, String term,
            SearchFilters.PeopleFilters filters, boolean fuzzy, int count, List<UUID> retainedIds) {
        boolean restricted = retainedIds != null;
        if (restricted && retainedIds.isEmpty()) {
            return List.of();
        }
        List<UUID> ids = restricted ? retainedIds : List.of(new UUID(0, 0));
        return fuzzy ? index(() -> documents.searchUsersFuzzySnapshot(term, viewerIdOrNull(viewer),
                filters.verifiedOnly(), filters.kind().name(), restricted, ids, count))
                : index(() -> documents.searchUsersSnapshot(term, likePrefix(term), viewerIdOrNull(viewer),
                filters.verifiedOnly(), filters.kind().name(), restricted, ids, count));
    }

    static int unpagedPeopleCandidateLimit(int pageSize) {
        return pageSize * CANDIDATE_MULTIPLIER;
    }

    /**
     * Handle autocomplete.
     *
     * <p>Separate from {@link #searchUsers} because the contract differs: it runs on every keystroke, so it
     * must be cheap and must never surprise. Prefix only — a fuzzy match that replaces what somebody is
     * halfway through typing is worse than no suggestion.
     *
     * <p>Not recorded in the recent-search list. An autocomplete fires on every keystroke, so recording it
     * would fill somebody's history with every prefix of every word they typed.
     *
     * <h2>Degraded fallback</h2>
     * When the {@code search_document} query fails with an infrastructure error, the same prefix is matched
     * against handles in identity instead ({@link AccountDirectory#findActiveByHandlePrefix}), and every row is
     * gated exactly as an index hit is — profile gate, blocks, searchability. The response is marked
     * {@code degraded}: no snippet, no verified badge, and handle order rather than popularity, because those come
     * from the index. {@code RUNBOOKS.md} RB-33.
     *
     * <p>Not {@code @Transactional}: the index read and the fallback each run in their own read-only transaction.
     * A failed statement aborts a PostgreSQL transaction, so a fallback inside the same one could not run.
     */
    public SearchResults suggestUsers(NexoraPrincipal viewer, String rawQuery, int limit) {
        String term = normalise(rawQuery);
        int pageSize = Math.min(cappedPageSize(limit), 10);

        consumeBudget(viewer);

        try {
            return readOnly(() -> {
                List<SearchDocumentEntity> candidates = index(() -> documents.suggestHandles(
                        likePrefix(term), viewerIdOrNull(viewer), pageSize * CANDIDATE_MULTIPLIER));
                return page(gateUsers(viewer, candidates, pageSize + 1, term, true), pageSize);
            });
        } catch (RuntimeException e) {
            if (!SearchHealth.isInfrastructureFailure(e)) {
                throw e;
            }
            log.warn("Handle suggest index query failed ({}); falling back to identity handle prefix",
                    e.getClass().getSimpleName());
            return readOnly(() -> suggestFromHandles(viewer, term, pageSize));
        }
    }

    /**
     * The fallback half of {@link #suggestUsers}: identity's handle-prefix candidates through the same gates.
     * Throws if identity is failing too, which {@code ProblemMapper} answers with {@code SEARCH_UNAVAILABLE}.
     */
    private SearchResults suggestFromHandles(NexoraPrincipal viewer, String term, int pageSize) {
        UUID viewerId = viewerIdOrNullUuid(viewer);
        List<AccountDirectory.Account> candidates = accounts
                .findActiveByHandlePrefix(term, pageSize * CANDIDATE_MULTIPLIER).stream()
                .filter(account -> viewerId == null || !viewerId.equals(account.userId()))
                .toList();
        if (candidates.isEmpty()) {
            return SearchResults.degraded(List.of(), false);
        }
        Set<UUID> userIds = candidates.stream()
                .map(AccountDirectory.Account::userId)
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(userIds);
        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, userIds);

        List<SearchResults.Hit> hits = new ArrayList<>(pageSize + 1);
        for (AccountDirectory.Account account : candidates) {
            if (hits.size() > pageSize) {
                break;
            }
            UUID userId = account.userId();
            PrivacySettings userSettings = settings.getOrDefault(userId, PrivacySettings.failClosed(userId));
            Relationship relationship = relationships.get(userId);
            if (!findable(viewer, account, relationship, userSettings)) {
                continue;
            }
            hits.add(new SearchResults.Hit(
                    SearchDocumentEntity.EntityType.USER.name(),
                    userId,
                    account.handle(),
                    account.displayName(),
                    null,
                    List.of(term),
                    false,
                    0L,
                    null,
                    null));
        }
        boolean hasMore = hits.size() > pageSize;
        return SearchResults.degraded(hasMore ? hits.subList(0, pageSize) : hits, hasMore);
    }

    /**
     * The two per-candidate people gates, shared by index hits and the degraded fallback: the profile gate
     * (blocks, private profiles, account state) and then searchability, a second and different question.
     */
    private boolean findable(NexoraPrincipal viewer, AccountDirectory.Account account, Relationship relationship,
                             PrivacySettings settings) {
        if (evaluator.evaluateProfile(viewer, account, relationship, settings).isDenied()) {
            return false;
        }
        PrivacyLevel searchability = settings.level(PrivacySetting.PROFILE_SEARCHABILITY);
        boolean isSelf = relationship != null && relationship.self();
        return isSelf || searchability.satisfiedBy(relationship);
    }

    /** Runs {@code work} in a read-only transaction of its own; inline when built without a transaction manager. */
    private <T> T readOnly(java.util.function.Supplier<T> work) {
        return readOnlyTransaction == null ? work.get() : readOnlyTransaction.execute(status -> work.get());
    }

    /**
     * Runs a search-index query and reports its outcome to {@link SearchHealth}, which is what
     * {@code /meta/status} reads. Only infrastructure failures count against search; anything else propagates
     * unrecorded.
     */
    private <T> T index(java.util.function.Supplier<T> query) {
        try {
            T result = query.get();
            if (health != null) {
                health.recordSuccess();
            }
            return result;
        } catch (RuntimeException e) {
            if (health != null && SearchHealth.isInfrastructureFailure(e)) {
                health.recordFailure();
            }
            throw e;
        }
    }

    // ------------------------------------------------------------------ posts

    /**
     * Searches posts.
     *
     * <p>Anonymous callers are permitted: a shared search link should work without an account. They simply
     * satisfy no relationship, so the gate reduces their results to public posts — the same evaluator, not a
     * separate public-only query.
     */
    @Transactional
    public SearchResults searchPosts(NexoraPrincipal viewer, String rawQuery, int limit) {
        return searchPosts(viewer, rawQuery, limit, null, SearchFilters.PostFilters.defaults());
    }

    /**
     * Searches posts with filters, a sort and a cursor.
     *
     * <p>The filters ({@code since}, {@code until}, {@code hasMedia}) narrow the index query; the content gate
     * then runs on every candidate exactly as for an unfiltered search. The cursor is bound to the viewer, this
     * endpoint and the normalised query plus every filter ({@link SearchFilters.PostFilters#filterHash}), so
     * changing any of them restarts rather than continues.
     *
     * @throws NexoraException {@code INVALID_CURSOR} for a cursor issued to another viewer, endpoint, query or
     *         filter set, or one that has expired
     */
    @Transactional
    public SearchResults searchPosts(NexoraPrincipal viewer, String rawQuery, int limit, String cursor,
                                     SearchFilters.PostFilters filters) {
        return searchPostDocuments(viewer, rawQuery, limit, cursor, filters, ENDPOINT_POSTS, "POSTS");
    }

    /**
     * Searches videos: short videos and posts carrying a video.
     *
     * <p>A short video is a post — its companion {@code posts_post} row holds the caption as its body and the
     * audience the item mirrors — so this is post search restricted to {@code media_kind} {@code VIDEO} or
     * {@code SHORT_VIDEO}. The same gate, the same audience pre-filter and the same exclusion of community and
     * private posts apply; a short video cannot be findable here and hidden on its own surface, because both read
     * the one post. Hits are {@code POST} hits with {@code mediaKind} set, keyed by the post id.
     */
    @Transactional
    public SearchResults searchVideos(NexoraPrincipal viewer, String rawQuery, int limit, String cursor,
                                      SearchFilters.PostFilters filters) {
        if (filters.media() != SearchFilters.Media.VIDEO) {
            throw new IllegalArgumentException("Video search needs the VIDEO media filter");
        }
        return searchPostDocuments(viewer, rawQuery, limit, cursor, filters, ENDPOINT_VIDEOS, "VIDEOS");
    }

    private SearchResults searchPostDocuments(NexoraPrincipal viewer, String rawQuery, int limit, String cursor,
                                              SearchFilters.PostFilters filters, String endpoint,
                                              String searchType) {
        String term = normalise(rawQuery);
        int pageSize = cappedPageSize(limit);
        long startedAt = System.nanoTime();
        UUID viewerId = viewerIdOrNullUuid(viewer);
        String filterHash = filters.filterHash(term);

        // Decoded before the budget is spent, so a stale link fails fast without costing a search.
        java.util.Optional<Cursor> after = cursors.decode(cursor, viewerId, endpoint, filterHash);

        consumeBudget(viewer);

        int requested = pageSize * CANDIDATE_MULTIPLIER;
        List<SearchDocumentEntity> candidates = postCandidates(term, viewerIdOrNull(viewer), filters,
                after.orElse(null), requested);

        List<SearchResults.Hit> hits = gatePosts(viewer, candidates, pageSize + 1, term);
        SearchPaging.Window window = SearchPaging.window(candidates, hits, pageSize, requested);

        String nextCursor = null;
        if (window.hasMore()) {
            nextCursor = encodePostCursor(term, window.cursorAt(), filters.sort(), viewerId, endpoint, filterHash);
        }
        SearchResults results = SearchResults.of(window.page(), nextCursor != null, nextCursor);

        // Only the first page is history: paging through results is not a new search.
        if (after.isEmpty()) {
            recordQuery(viewer, term, searchType, results.results().size(), startedAt);
        }
        return results;
    }

    private List<SearchDocumentEntity> postCandidates(String term, String excludeOwner,
                                                      SearchFilters.PostFilters filters, Cursor after,
                                                      int requested) {
        boolean first = after == null;
        String afterId = first ? NO_ID : after.lastId().toString();
        return index(() -> switch (filters.sort()) {
            case RELEVANT -> documents.searchPostsByRelevance(term, excludeOwner,
                    filters.sinceOrFloor(), filters.untilOrCeiling(), filters.media().name(),
                    first, first ? 0d : after.sortKeyAsDouble(), afterId, requested);
            case RECENT -> documents.searchPostsByRecency(term, excludeOwner,
                    filters.sinceOrFloor(), filters.untilOrCeiling(), filters.media().name(),
                    first, first ? SearchFilters.PostFilters.FLOOR : after.sortKeyAsInstant(), afterId,
                    requested);
        });
    }

    /**
     * The keyset position after {@code at}. For relevance that is the document's rank for this query, read back
     * by primary key; a document removed from the index in the meantime ends the results rather than guessing a
     * position.
     */
    private String encodePostCursor(String term, SearchDocumentEntity at, SearchFilters.Sort sort,
                                    UUID viewerId, String endpoint, String filterHash) {
        if (at == null) {
            return null;
        }
        Instant now = clock.instant();
        return switch (sort) {
            case RECENT -> cursors.encode(Cursor.ofInstant(at.getCreatedAt(), at.getEntityId(),
                    viewerId, endpoint, filterHash, now));
            case RELEVANT -> documents.postRank(term, at.getEntityId())
                    .map(rank -> cursors.encode(Cursor.ofScore(rank, at.getEntityId(),
                            viewerId, endpoint, filterHash, now)))
                    .orElse(null);
        };
    }

    // ------------------------------------------------------------------ hashtags

    /**
     * Searches hashtags by prefix.
     *
     * <p>No privacy gate, and that is correct rather than an omission: a hashtag is a word somebody chose in
     * order to be discoverable, and the document holds only the tag and a use count. It carries no author and
     * no body, so there is nothing about any individual to withhold. The <em>posts</em> behind a tag are
     * gated when they are fetched.
     */
    @Transactional(readOnly = true)
    public SearchResults searchHashtags(NexoraPrincipal viewer, String rawQuery, int limit) {
        String term = normalise(rawQuery).replace("#", "");
        int pageSize = cappedPageSize(limit);

        consumeBudget(viewer);

        List<SearchDocumentEntity> rows = index(() -> documents.searchHashtags(likePrefix(term), pageSize + 1));
        if (rows.isEmpty() && com.nexora.platform.text.LinearScanner.codePointLength(term) >= 3) {
            // Typo tolerance: nothing starts with what was typed, so try what it looks like. Only as a fallback —
            // a prefix match is what somebody mid-word expects, and mixing look-alikes into it would reorder
            // the list under their cursor.
            rows = index(() -> documents.searchHashtagsFuzzy(term, pageSize + 1));
        }
        List<SearchResults.Hit> hits = rows.stream()
                .map(document -> hashtagHit(document, term))
                .toList();

        return page(hits, pageSize);
    }

    // ------------------------------------------------------------------ combined

    /**
     * One query across people, posts and hashtags.
     *
     * <p>Interleaved rather than concatenated: people first, then hashtags, then posts. That order is a
     * product judgement and not a ranking artefact — somebody typing a name almost always wants the person,
     * and burying a person under twenty posts that mention them is the most common way a combined search box
     * feels wrong.
     *
     * <p>Each section is separately gated by its own path, so the combined surface cannot become a way to see
     * something the type-specific surface would withhold.
     */
    @Transactional
    public SearchResults searchAll(NexoraPrincipal viewer, String rawQuery, int limit) {
        String term = normalise(rawQuery);
        int pageSize = cappedPageSize(limit);
        long startedAt = System.nanoTime();

        // One budget consumption for the whole combined query rather than one per section. Charging three
        // times for a single user action would make the anti-scraping limit fire at a third of its
        // documented rate, which is the sort of thing that gets a limiter raised until it stops working.
        consumeBudget(viewer);

        int perSection = Math.max(2, pageSize / 2);

        List<SearchResults.Hit> combined = new ArrayList<>(pageSize + 1);
        combined.addAll(gateUsers(viewer,
                index(() -> documents.searchUsers(term, likePrefix(term), viewerIdOrNull(viewer),
                        false, SearchFilters.PeopleFilters.Kind.ANY.name(),
                        perSection * CANDIDATE_MULTIPLIER)),
                perSection, term, false));
        combined.addAll(index(() -> documents.searchHashtags(likePrefix(term.replace("#", "")), 3)).stream()
                .map(document -> hashtagHit(document, term))
                .toList());
        SearchFilters.PostFilters unfiltered = SearchFilters.PostFilters.defaults();
        combined.addAll(gatePosts(viewer,
                index(() -> documents.searchPostsByRelevance(term, viewerIdOrNull(viewer),
                        unfiltered.sinceOrFloor(), unfiltered.untilOrCeiling(), unfiltered.media().name(),
                        true, 0d, NO_ID, perSection * CANDIDATE_MULTIPLIER)),
                pageSize + 1 - combined.size(), term));

        SearchResults results = page(combined, pageSize);
        recordQuery(viewer, term, "ALL", results.results().size(), startedAt);
        return results;
    }

    // ------------------------------------------------------------------ recent / trending

    /** The caller's own recent searches, newest first. */
    @Transactional(readOnly = true)
    public List<Recent> recentQueries(NexoraPrincipal viewer) {
        return recentQueries.findRecent(viewer.userId(), Limit.of(RECENT_QUERIES_KEPT)).stream()
                .map(row -> new Recent(row.getQuery(), row.getSearchedAt()))
                .toList();
    }

    /** Clears the caller's search history. */
    @Transactional
    public int clearRecentQueries(NexoraPrincipal viewer) {
        int removed = recentQueries.clearForUser(viewer.userId());
        log.info("Cleared {} recent search(es) for {}", removed, viewer.userId());
        return removed;
    }

    /**
     * Trending terms.
     *
     * <p>Returns an empty list, not fabricated content, until {@code TrendingWorker} has run. A trending list
     * populated from raw popularity would look identical to a real one and would be wrong in a specific way:
     * a term that is always popular is not trending, and presenting it as such makes the surface useless
     * while appearing to work.
     */
    @Transactional(readOnly = true)
    public Trending trending(String countryCode, int limit) {
        int pageSize = cappedPageSize(limit);
        boolean global = countryCode == null || countryCode.isBlank();
        String scope = global ? "GLOBAL" : countryCode.strip().toUpperCase(Locale.ROOT);
        java.util.function.Supplier<Trending> load = () -> loadTrending(global ? null : scope, pageSize);
        // Cached per (scope, page size) under trend:search:<scope>:<limit>, 10 min, evicted by TrendingWorker after
        // each replacement. The value is aggregate terms with no per-viewer content, so one entry serves everyone.
        // Only a two-letter country is ever a key: `country` is caller-supplied, and an arbitrary string must not
        // become a key (or a key-shape error) — anything else is read uncached and finds no rows.
        if (cache == null || !(global || TWO_LETTER_COUNTRY.matcher(scope).matches())) {
            return load.get();
        }
        return cache.getOrLoad(com.nexora.platform.cache.CacheNamespace.TRENDING,
                        com.nexora.platform.cache.CacheKey.of("search", scope, Integer.toString(pageSize)),
                        Trending.class, () -> java.util.Optional.of(load.get()))
                .orElseGet(load);
    }

    private static final java.util.regex.Pattern TWO_LETTER_COUNTRY = java.util.regex.Pattern.compile("^[A-Z]{2}$");

    /** The trending read itself; {@code countryCode} is null for the global list. */
    private Trending loadTrending(String countryCode, int pageSize) {
        List<TrendingEntity> rows = index(() -> countryCode == null
                ? trending.findGlobal(Limit.of(pageSize))
                : trending.findForCountry(countryCode, Limit.of(pageSize)));

        return new Trending(
                rows.stream()
                        .map(row -> new TrendingTerm(row.getTerm(), row.getVolume(), row.getComputedAt()))
                        .toList(),
                rows.isEmpty() ? trending.lastComputedAt().orElse(null) : rows.get(0).getComputedAt());
    }

    // ------------------------------------------------------------------ gating

    /**
     * Applies the profile gate and the searchability setting to user candidates.
     *
     * <p>Fixed query count regardless of candidate count: one account batch, one settings batch, one
     * relationship batch. Calling the gate per candidate would be four queries each, which for a 4x
     * over-fetched page of twenty is 320 queries for one search.
     */
    List<SearchResults.Hit> gateUsers(NexoraPrincipal viewer,
                                              List<SearchDocumentEntity> candidates,
                                              int wanted,
                                              String term,
                                              boolean identityOnlyMatch) {
        if (candidates.isEmpty() || wanted <= 0) {
            return List.of();
        }

        Set<UUID> userIds = candidates.stream()
                .map(SearchDocumentEntity::getEntityId)
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));

        Map<UUID, AccountDirectory.Account> resolved = accounts.findAllById(userIds).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(userIds);
        Map<UUID, Relationship> relationships =
                socialGraph.relationships(viewerIdOrNullUuid(viewer), userIds);
        Map<UUID, String> currentBios = profiles.currentBios(userIds);

        List<SearchResults.Hit> hits = new ArrayList<>(Math.min(wanted, candidates.size()));
        for (SearchDocumentEntity document : candidates) {
            if (hits.size() >= wanted) {
                break;
            }

            UUID userId = document.getEntityId();
            AccountDirectory.Account account = resolved.get(userId);
            if (account == null) {
                // In the index, absent from identity. A deleted account whose document has not been reaped —
                // skip it and let the reconciliation loop remove the row.
                log.debug("Search candidate {} has no account; skipping", userId);
                continue;
            }

            PrivacySettings userSettings =
                    settings.getOrDefault(userId, PrivacySettings.failClosed(userId));
            Relationship relationship = relationships.get(userId);

            // The profile gate, then searchability, which is a *second and different* question from visibility.
            // An account can be publicly viewable by anyone who has its link and still decline to be findable by
            // name, and conflating the two would remove that choice. Shared with the degraded suggest fallback.
            if (!findable(viewer, account, relationship, userSettings)) {
                continue;
            }
            // An old handle or display name must not become a way to discover a name the person removed.
            if (!java.util.Objects.equals(document.getHandle(), account.handle())
                    || !java.util.Objects.equals(document.getTitle(), account.displayName())) {
                continue;
            }

            String currentBio = currentBios.get(userId);
            String searchableBio = ProfileDirectory.publicBioSearchable(userSettings) ? currentBio : null;
            if (!identityOnlyMatch && document.getBody() != null
                    && !java.util.Objects.equals(document.getBody(), searchableBio)) {
                // Text matching/ranking could have used a now-hidden or edited bio. Suppressing the
                // snippet alone would still disclose the removed words via the match. Wait for the
                // source re-index; handle-prefix and fuzzy identity-only paths remain safe meanwhile.
                continue;
            }
            PrivacyLevel bioVisibility = userSettings.level(PrivacySetting.PROFILE_BIO_VISIBILITY);
            boolean bioVisible = (relationship != null && relationship.self())
                    || bioVisibility.satisfiedBy(relationship);

            hits.add(new SearchResults.Hit(
                    SearchDocumentEntity.EntityType.USER.name(),
                    userId,
                    account.handle(),
                    account.displayName(),
                    bioVisible ? currentBio : null,
                    List.of(term),
                    // From the index (V1065), which the reconciliation loop keeps in step with the profile.
                    document.isVerified(),
                    (long) document.getPopularity(),
                    null,
                    document.getAccountKind()));
        }
        return hits;
    }

    /**
     * Applies the content gate to the current facts of post candidates. A stale document may still
     * describe a now-private, deleted, archived, container-scoped or page-authored post, or match
     * words removed by an edit. Resolve the bounded candidate page from the owning module first.
     * Candidate order and the cursor remain index-based; stale rows are simply withheld.
     */
    private List<SearchResults.Hit> gatePosts(NexoraPrincipal viewer,
                                              List<SearchDocumentEntity> candidates,
                                              int wanted,
                                              String term) {
        if (candidates.isEmpty() || wanted <= 0) {
            return List.of();
        }

        Map<UUID, PostAccess.SearchCandidate> live = posts.currentSearchCandidates(
                candidates.stream().map(SearchDocumentEntity::getEntityId).toList());
        // Body equality also prevents a removed phrase from remaining discoverable by a stale index
        // match even if the replacement body is still public. Fail closed when the source row is absent.
        List<SearchDocumentEntity> current = candidates.stream().filter(document -> {
            PostAccess.SearchCandidate source = live.get(document.getEntityId());
            return source != null && document.getEntityId().equals(source.postId())
                    && source.authorId() != null && source.authorId().equals(document.getOwnerId())
                    && java.util.Objects.equals(source.body(), document.getBody());
        }).toList();
        if (current.isEmpty()) {
            return List.of();
        }

        Set<UUID> authorIds = current.stream()
                .map(document -> live.get(document.getEntityId()).authorId())
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));

        Map<UUID, AccountDirectory.Account> authors = accounts.findAllById(authorIds).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(authorIds);
        Map<UUID, Relationship> relationships =
                socialGraph.relationships(viewerIdOrNullUuid(viewer), authorIds);

        // Safety labels for the candidate set. A removed post lingers in the index until the indexer catches
        // up, and search must not be the surface where it is still findable — that is the same "the index is a
        // candidate set, not an authorization decision" property applied to moderation rather than to privacy.
        Map<UUID, com.nexora.moderation.api.ContentSafety.Label> labels = contentSafety.labelsFor(
                com.nexora.moderation.api.ContentSafety.ContentType.POST,
                current.stream().map(SearchDocumentEntity::getEntityId).toList());

        // Off the principal, so this gate cannot disagree with the post, story or comment gate about the same
        // viewer. Null for an anonymous searcher, which withholds any geo-restricted result.
        String viewerCountry =
                viewer == null || viewer.isAnonymous() ? null : viewer.countryCode();

        List<SearchResults.Hit> hits = new ArrayList<>(Math.min(wanted, current.size()));
        for (SearchDocumentEntity document : current) {
            if (hits.size() >= wanted) {
                break;
            }

            PostAccess.SearchCandidate source = live.get(document.getEntityId());
            UUID authorId = source.authorId();
            AccountDirectory.Account author = authors.get(authorId);
            if (author == null) {
                continue;
            }

            com.nexora.privacy.api.Audience audience = parseAudience(source.audience());
            if (audience == null) {
                continue;
            }

            com.nexora.moderation.api.ContentSafety.Label label = labels.get(document.getEntityId());
            PrivacyDecision gate = evaluator.evaluateContent(
                    viewer,
                    author,
                    relationships.get(authorId),
                    settings.getOrDefault(authorId, PrivacySettings.failClosed(authorId)),
                    audience,
                    false,
                    false,
                    // withholdsFrom rather than hidesContent, so a geo-restricted post is not findable from
                    // inside the restricted country. Search is the surface where this matters most: it is how
                    // somebody looks for content they have heard about, so leaving the geo check out here
                    // would make the restriction trivially bypassable by searching for the post instead of
                    // opening it.
                    label == null ? null : new com.nexora.privacy.api.ContentLabel(
                            label.withholdsFrom(viewerCountry),
                            label.requiresAdult(),
                            label.interstitial()),
                    ErrorCode.POST_NOT_FOUND);
            if (gate.isDenied()) {
                continue;
            }

            hits.add(new SearchResults.Hit(
                    SearchDocumentEntity.EntityType.POST.name(),
                    document.getEntityId(),
                    author.handle(),
                    null,
                    snippet(source.body()),
                    List.of(term),
                    false,
                    (long) document.getPopularity(),
                    document.getMediaKind(),
                    null));
        }
        return hits;
    }

    /** A hashtag row. Ungated: see {@link #searchHashtags}. */
    private static SearchResults.Hit hashtagHit(SearchDocumentEntity document, String term) {
        return new SearchResults.Hit(
                SearchDocumentEntity.EntityType.HASHTAG.name(),
                document.getEntityId(),
                null,
                document.getTitle(),
                null,
                List.of(term),
                false,
                (long) document.getPopularity(),
                null,
                null);
    }

    // ------------------------------------------------------------------ internals

    /**
     * Trims a page to size and reports whether more exists.
     *
     * <p>{@code hasMore} comes from having asked for one more than the page size, so it is a fact rather than
     * an estimate — which is why there is no total count on {@link SearchResults}.
     */
    private static SearchResults page(List<SearchResults.Hit> hits, int pageSize) {
        boolean hasMore = hits.size() > pageSize;
        List<SearchResults.Hit> trimmed = hasMore ? hits.subList(0, pageSize) : hits;
        return SearchResults.of(trimmed, hasMore, null);
    }

    /**
     * Normalises and validates the query.
     *
     * <p>Lower-cased and whitespace-collapsed. Deliberately not stripped of punctuation or accents: a query
     * is what the person typed, and rewriting it means the results answer a different question. Length is
     * counted in code points, so a query of emoji is not mistaken for one four times longer.
     */
    static String normalise(String raw) {
        if (raw == null) {
            throw NexoraException.validation("q", "REQUIRED", "Type something to search for.");
        }
        String term = raw.strip().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT);
        int length = com.nexora.platform.text.LinearScanner.codePointLength(term);
        if (length < MIN_QUERY_LENGTH) {
            throw NexoraException.validation("q", "TOO_SHORT",
                    "Search needs at least %d characters.".formatted(MIN_QUERY_LENGTH));
        }
        if (length > MAX_QUERY_LENGTH) {
            throw NexoraException.validation("q", "TOO_LONG",
                    "That search is too long.");
        }
        return term;
    }

    /**
     * Builds a {@code LIKE} prefix pattern, escaping the wildcards.
     *
     * <p>Without the escaping a query of {@code %} matches everything and a query of {@code _} matches every
     * two-character handle — not an injection, since the value is still bound as a parameter, but a way to
     * make the index return its entire contents for a one-character query.
     */
    private static String likePrefix(String term) {
        return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
    }

    /**
     * A short excerpt.
     *
     * <p>Cut at a word boundary rather than mid-word, and not centred on the match. Centring would be nicer
     * and needs the match offset, which {@code ts_rank} does not give us; {@code ts_headline} does and costs
     * a re-parse of every returned document. A leading excerpt is the honest cheap version.
     */
    private static String snippet(String body) {
        if (body == null) {
            return null;
        }
        String collapsed = body.strip().replaceAll("\\s+", " ");
        if (collapsed.length() <= 160) {
            return collapsed;
        }
        int cut = collapsed.lastIndexOf(' ', 160);
        return collapsed.substring(0, cut < 80 ? 160 : cut) + "…";
    }

    int cappedPageSize(int requested) {
        if (requested <= 0) {
            return limits.pageSizeDefault();
        }
        return Math.min(requested, limits.pageSizeMax());
    }

    /**
     * Consumes the search read budget.
     *
     * <p>{@link RateLimitPolicy#SEARCH} fails <b>open</b>, which is right for this call site: search is the
     * highest-leverage scraping surface, and it is also the surface where denying everything because Redis is
     * down turns a cache incident into "the product is broken". The abuse this bounds is bounded and
     * detectable after the fact; the outage would not be.
     *
     * <p>Anonymous callers share one bucket. That is coarse and intentional — an anonymous caller has no
     * identity to charge, and the alternative (per-IP only) is defeated by any proxy pool.
     */
    void consumeBudget(NexoraPrincipal viewer) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.SEARCH,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));
    }

    /**
     * Records the query: in the person's own history, and in the aggregate log.
     *
     * <p>Two different things with two different privacy properties. The history is theirs, holds plaintext
     * and is deletable by them. The log is ours, is not scoped to anybody, and therefore holds a hash and a
     * length — enough to find queries that return nothing, and not enough to reconstruct what one person
     * searched for.
     *
     * <p>Anonymous searches are logged in aggregate and never recorded as history, because there is nobody to
     * show it to.
     */
    void recordQuery(NexoraPrincipal viewer, String term, String searchType,
                             int resultCount, long startedAtNanos) {
        int latencyMs = (int) ((System.nanoTime() - startedAtNanos) / 1_000_000L);

        try {
            queryLog.save(QueryLogEntity.of(term, searchType, resultCount, latencyMs, clock.instant()));
        } catch (RuntimeException e) {
            // Analytics must never fail a search. A person looking for their friend does not care that we
            // could not write a metric.
            log.debug("Could not write the search query log: {}", e.toString());
        }

        if (viewer == null || viewer.isAnonymous()) {
            return;
        }

        try {
            Instant now = clock.instant();
            RecentQueryEntity.Key key = new RecentQueryEntity.Key(viewer.userId(), term);
            RecentQueryEntity existing = recentQueries.findById(key).orElse(null);
            if (existing == null) {
                recentQueries.save(new RecentQueryEntity(viewer.userId(), term, now));
                recentQueries.pruneToNewest(viewer.userId().toString(), RECENT_QUERIES_KEPT);
            } else {
                existing.touch(now);
                recentQueries.save(existing);
            }
        } catch (RuntimeException e) {
            log.debug("Could not record a recent search: {}", e.toString());
        }
    }

    private static String viewerIdOrNull(NexoraPrincipal viewer) {
        UUID id = viewerIdOrNullUuid(viewer);
        return id == null ? null : id.toString();
    }

    private static UUID viewerIdOrNullUuid(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }

    private static com.nexora.privacy.api.Audience parseAudience(String value) {
        if (value == null) {
            return null;
        }
        try {
            return com.nexora.privacy.api.Audience.valueOf(value);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ view types

    public record Recent(String query, Instant searchedAt) {
        /** Never prints the query. */
        @Override
        public String toString() {
            return "Recent[length=%d, at=%s]".formatted(query == null ? 0 : query.length(), searchedAt);
        }
    }

    /**
     * @param computedAt when the trending set was last computed, or null if it never has been. Surfaced so a
     *                   client can say "not available yet" instead of rendering an empty list as "nothing is
     *                   trending", which are different claims
     */
    public record Trending(List<TrendingTerm> terms, Instant computedAt) {
    }

    public record TrendingTerm(String term, int volume, Instant computedAt) {
    }
}
