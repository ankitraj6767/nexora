package com.nexora.search.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.HashtagInsights;
import com.nexora.search.infrastructure.TrendingRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Computes what is trending, from hashtag velocity in public posts.
 *
 * <h2>Why {@code search_trending} was empty until this existed</h2>
 * The table has been in the schema since {@code V1010} with a comment on its {@code velocity} column reading "rate of
 * change, not raw volume. A term that is always popular is not trending." Nothing produced rows, and
 * {@code GET /search/trending} returned an empty list with a null {@code computedAt} so a client could distinguish
 * "not computed yet" from "nothing is trending".
 *
 * <p>It was deliberately not backfilled from raw popularity, and that restraint is the reason this class looks the
 * way it does: the highest-<b>volume</b> terms on any platform are the permanent ones, so a volume-ordered list shows
 * the same words every day and looks exactly like a working feature while being useless.
 *
 * <h2>The source is public posts, not search logs</h2>
 * Both search tables were rejected — one stores queries hashed with no actor column, the other is per-account search
 * history that no role may read. The full reasoning is on {@link HashtagInsights}. Hashtags in public posts are
 * content people published deliberately, are already world-readable, and are what a trending list is about.
 *
 * <h2>The measure</h2>
 * <pre>
 *   velocity = (recentAuthors / max(baselineAuthors, FLOOR)) − 1
 * </pre>
 * A tag used by 50 accounts today and 5 yesterday scores 9; one used by 5000 both days scores 0. The floor stops a
 * zero baseline producing an infinite score — without it, the first use of any brand-new tag would top the list,
 * which is both wrong and trivially manipulable by one account.
 *
 * <h2>Two bounds that are the anti-manipulation controls</h2>
 * <ul>
 *   <li><b>Distinct authors, not posts.</b> Counted by {@link HashtagInsights}, so one account posting a tag two
 *       hundred times contributes one. Gaming the list costs real accounts rather than real effort.</li>
 *   <li><b>A floor on participation.</b> A tag below {@link #MIN_DISTINCT_AUTHORS} never trends, whatever its
 *       velocity. Ten people using something new is not a trend, and admitting it would make the list a reflection
 *       of whatever a small group did in the last few hours.</li>
 * </ul>
 *
 * <h2>Global scope only</h2>
 * {@code search_trending.scope} permits {@code COUNTRY} and nothing writes it. Per-country trending needs a country
 * on each post, which the schema does not carry — and inferring one from the author's region would make a trending
 * list a statement about where its participants live. {@code TrendingRepository#findForCountry} deliberately does not
 * fall back to global, so the surface can say "not available for your region yet" rather than showing a global list
 * under a country heading.
 */
@Component
public class TrendingWorker {

    private static final Logger log = LoggerFactory.getLogger(TrendingWorker.class);

    /** The window whose activity counts as "now". */
    private static final Duration RECENT_WINDOW = Duration.ofHours(6);

    /**
     * How far back the comparison baseline reaches, ending where the recent window begins.
     *
     * <p>Four times the recent window, so a daily rhythm does not read as growth: a tag used every evening would
     * otherwise show a large velocity every evening.
     */
    private static final Duration BASELINE_WINDOW = Duration.ofHours(24);

    /**
     * The smallest baseline used in the ratio.
     *
     * <p>Stops a zero baseline producing an infinite score. Three rather than one, because a baseline of one is
     * noise — a tag nobody used yesterday and three people used today is not information.
     */
    private static final double BASELINE_FLOOR = 3.0;

    /** How many distinct accounts must have used a tag in the recent window for it to be eligible at all. */
    private static final int MIN_DISTINCT_AUTHORS = 25;

    /** How many terms are published. A trending list longer than this is a directory. */
    private static final int PUBLISH_LIMIT = 20;

    /** Candidate tags read per window. Bounded: this is a group-by over the two largest tables in {@code posts}. */
    private static final int CANDIDATE_LIMIT = 500;

    private final HashtagInsights hashtags;
    private final TrendingRepository trending;
    /**
     * The single transaction {@link #compute} replaces the list in.
     *
     * <p>An explicit template rather than {@code @Transactional} on {@code compute}, for the reason
     * {@link com.nexora.platform.event.OutboxDrainWorker} records: {@link #run} calls it on {@code this}, and a
     * self-invocation never passes through the Spring proxy.
     *
     * <p>This one failed silently rather than loudly, which made it the worst of the three. {@code compute}
     * deletes the published list and re-inserts it, and its own comment says the two are in one transaction
     * precisely so that readers never see an empty table. With the annotation inert they were separate
     * auto-commits — so the window the comment rules out was real, and a reader landing in it got "nothing is
     * trending", which is a wrong answer served confidently.
     */
    private final TransactionTemplate computeTransaction;
    private final Clock clock;
    /** Where {@code SearchService#trending} caches the list; null means nothing to refresh. */
    private final com.nexora.platform.cache.CachePort cache;

    public TrendingWorker(HashtagInsights hashtags,
                          TrendingRepository trending,
                          PlatformTransactionManager transactions,
                          Clock clock) {
        this(hashtags, trending, transactions, clock, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public TrendingWorker(HashtagInsights hashtags,
                          TrendingRepository trending,
                          PlatformTransactionManager transactions,
                          Clock clock,
                          com.nexora.platform.cache.CachePort cache) {
        this.cache = cache;
        this.hashtags = hashtags;
        this.trending = trending;
        this.computeTransaction = new TransactionTemplate(transactions);
        this.computeTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
    }

    /**
     * One computation.
     *
     * <p>Every fifteen minutes. Trending is slow-moving by construction — the recent window is six hours — so a
     * faster schedule would recompute the same answer, and a much slower one would make the list visibly stale
     * during something genuinely fast-moving.
     */
    @Scheduled(fixedDelayString = "${nexora.search.trending-interval:PT15M}")
    public void run() {
        try {
            computeTransaction.executeWithoutResult(status -> compute());
        } catch (RuntimeException e) {
            // Failing leaves the previous list in place, which is the right degradation: a stale trending list is a
            // minor inaccuracy and an empty one is a visibly broken surface.
            log.warn("Trending computation failed; the previous list stands: {}", e.toString());
            return;
        }
        refreshCache();
    }

    /**
     * Drops every cached {@code GET /search/trending} page ({@code CacheNamespace.TRENDING}) once the replacement has
     * committed, so the next read loads the new list rather than serving the old one for the rest of its 10-minute
     * TTL. After the commit, never before: evicting first would let a read in between re-cache the old rows.
     *
     * <p>A namespace scan, which is right here and nowhere near a request: one small namespace, every fifteen minutes.
     * A failure is logged and left to the TTL — trending that is ten minutes stale is not a defect, and there is no
     * write left to fail.
     */
    private void refreshCache() {
        if (cache == null) {
            return;
        }
        try {
            cache.evictNamespace(com.nexora.platform.cache.CacheNamespace.TRENDING);
        } catch (RuntimeException e) {
            log.warn("Trending recomputed but the cached lists could not be evicted; they expire within {}: {}",
                    com.nexora.platform.cache.CacheNamespace.TRENDING.ttl(), e.toString());
        }
    }

    /**
     * Recomputes and republishes the global list.
     *
     * <p>The whole list is replaced in one transaction. Two transactions would leave a window where the table is
     * empty, and readers would see that as "nothing is trending" — a wrong answer served confidently, rather than a
     * stale one served briefly.
     *
     * <p>That transaction is opened by {@link #run} through {@link #computeTransaction} rather than by an
     * annotation here, which is what finally makes the paragraph above true — see the field's comment.
     */
    public void compute() {
        Instant now = clock.instant();
        Instant recentFrom = now.minus(RECENT_WINDOW);
        Instant baselineFrom = now.minus(BASELINE_WINDOW);

        Map<String, Long> recent = toCounts(
                hashtags.hashtagAuthorCounts(recentFrom, now, CANDIDATE_LIMIT));
        if (recent.isEmpty()) {
            log.debug("No public hashtag use in the last {}; trending unchanged", RECENT_WINDOW);
            return;
        }
        Map<String, Long> baseline = toCounts(
                hashtags.hashtagAuthorCounts(baselineFrom, recentFrom, CANDIDATE_LIMIT));

        List<Scored> scored = new ArrayList<>(recent.size());
        recent.forEach((tag, recentAuthors) -> {
            if (recentAuthors < MIN_DISTINCT_AUTHORS) {
                return;
            }
            double before = Math.max(baseline.getOrDefault(tag, 0L), BASELINE_FLOOR);
            double velocity = (recentAuthors / before) - 1.0;
            if (velocity <= 0) {
                // Flat or falling. Excluded rather than published with a negative score: "trending" means rising,
                // and including stable tags would make this a popularity list wearing the wrong label.
                return;
            }
            scored.add(new Scored(tag, recentAuthors, velocity));
        });

        if (scored.isEmpty()) {
            // Genuinely nothing is trending. The list is cleared rather than left, so the surface reports a true
            // statement instead of showing a stale one indefinitely.
            replace(List.of());
            log.debug("Nothing met the trending threshold; list cleared");
            return;
        }

        scored.sort((a, b) -> Double.compare(b.velocity(), a.velocity()));
        List<TrendingEntity> rows = new ArrayList<>(Math.min(scored.size(), PUBLISH_LIMIT));
        for (Scored entry : scored.subList(0, Math.min(scored.size(), PUBLISH_LIMIT))) {
            rows.add(new TrendingEntity(Uuid7.generate(), TrendingEntity.Scope.GLOBAL, null,
                    entry.tag(),
                    // entity_type/entity_id are left null: a hashtag is not an entity with a row, and pointing at
                    // posts_hashtag would give clients an id they have no endpoint for.
                    null, null,
                    (int) Math.min(entry.authors(), Integer.MAX_VALUE),
                    (float) entry.velocity(), now));
        }
        replace(rows);

        log.info("Trending recomputed: {} tag(s) published from {} candidate(s)",
                rows.size(), recent.size());
    }

    /** Clear-then-insert, in the caller's transaction. See {@code TrendingRepository#deleteScope}. */
    private void replace(List<TrendingEntity> rows) {
        trending.deleteScope(TrendingEntity.Scope.GLOBAL.name());
        if (!rows.isEmpty()) {
            trending.saveAll(rows);
        }
    }

    /** The last computation's instant, so a caller can report freshness. */
    @Transactional(readOnly = true)
    public Instant lastComputedAt() {
        return trending.lastComputedAt().orElse(null);
    }

    /** The published list. */
    @Transactional(readOnly = true)
    public List<TrendingEntity> current() {
        return trending.findGlobal(Limit.of(PUBLISH_LIMIT));
    }

    private static Map<String, Long> toCounts(List<HashtagInsights.Usage> usage) {
        Map<String, Long> counts = new HashMap<>(usage.size());
        usage.forEach(entry -> counts.put(entry.tag(), entry.authors()));
        return counts;
    }

    /** @param authors distinct accounts, not posts — see the class comment */
    private record Scored(String tag, long authors, double velocity) {
    }
}
