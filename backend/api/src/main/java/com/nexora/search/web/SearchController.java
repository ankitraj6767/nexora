package com.nexora.search.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.search.api.SearchResults;
import com.nexora.search.domain.SearchFilters;
import com.nexora.search.domain.SearchService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * Search.
 *
 * <h2>Why searching needs no permission of its own</h2>
 * These endpoints carry the same permissions as reading the things they find — {@code users:profile:read} for
 * people, {@code posts:post:read} for posts. That is not laziness about granularity. Search grants no access
 * a reader does not already have: every result passes the same privacy gate the entity's own endpoint applies,
 * so a distinct {@code search:*} permission would imply search could be granted or withheld independently of
 * reading, which is not true. Anybody who can read profiles can already find them by trying handles.
 *
 * <p>What search genuinely is, uniquely, is the highest-leverage <b>scraping</b> surface. That is bounded by
 * {@code RateLimitPolicy.SEARCH} rather than by a permission, because the risk is volume rather than
 * capability.
 *
 * <p>The search <em>history</em> endpoints do carry their own permissions, because a history is new data about
 * a person rather than a new view of existing data.
 *
 * <h2>Anonymous search is permitted, and is not a different query</h2>
 * A signed-out visitor runs the same query through the same gate; they simply satisfy no relationship, so the
 * gate reduces their results to public content. There is no separate "public search" path — a second query
 * would be a second place for the visibility rules to be implemented, and therefore a second place for them to
 * be wrong.
 */
@RestController
@RequestMapping("/api/v1/search")
public class SearchController {

    private final SearchService search;

    public SearchController(SearchService search) {
        this.search = search;
    }

    /**
     * Everything, in one ranked list: people, then hashtags, then posts.
     *
     * <p>That ordering is a product decision rather than a ranking artefact. Somebody typing a name almost
     * always wants the person, and burying them under posts that mention them is the commonest way a combined
     * search box feels broken.
     */
    @GetMapping
    @PermitAnonymous(reason = "A shared search link must work without an account. Every result passes the "
            + "same privacy gate as the entity's own endpoint; an anonymous viewer satisfies no relationship, "
            + "so the gate reduces the results to public content rather than a separate query doing so.",
            enrichedWhenAuthenticated = true)
    public SearchResults searchAll(@RequestParam("q") String query,
                                   @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return search.searchAll(CurrentPrincipal.get(), query, limit);
    }

    @GetMapping("/users")
    @PermitAnonymous(reason = "People search over public profiles. PROFILE_SEARCHABILITY is applied per "
            + "candidate at query time, so an account that has opted out of being found is absent for "
            + "anonymous and authenticated callers alike.",
            enrichedWhenAuthenticated = true)
    public SearchResults searchUsers(@RequestParam("q") String query,
                                     @RequestParam(name = "limit", defaultValue = "20") int limit,
                                     @RequestParam(name = "verified", required = false) Boolean verified,
                                     @RequestParam(name = "kind", required = false) String kind) {
        return search.searchUsers(CurrentPrincipal.get(), query, limit,
                SearchFilters.PeopleFilters.parse(verified, kind, false));
    }

    /**
     * Creators and businesses: people search restricted to accounts holding a {@code CREATOR} or
     * {@code BUSINESS} grant (or declared account type). {@code kind} narrows to one of the two.
     *
     * <p>Not a separate discovery surface with separate rules: the same candidate query, the same profile gate,
     * the same {@code PROFILE_SEARCHABILITY} check. A creator who has opted out of being found is absent here
     * exactly as from people search.
     */
    @GetMapping("/creators")
    @PermitAnonymous(reason = "People search narrowed to creator and business accounts. The same profile gate "
            + "and PROFILE_SEARCHABILITY check run per candidate, so an account that has opted out of being "
            + "found is absent for anonymous and authenticated callers alike.",
            enrichedWhenAuthenticated = true)
    public SearchResults searchCreators(@RequestParam("q") String query,
                                        @RequestParam(name = "limit", defaultValue = "20") int limit,
                                        @RequestParam(name = "verified", required = false) Boolean verified,
                                        @RequestParam(name = "kind", required = false) String kind) {
        return search.searchUsers(CurrentPrincipal.get(), query, limit,
                SearchFilters.PeopleFilters.parse(verified, kind, true));
    }

    /**
     * Handle autocomplete.
     *
     * <p>Prefix only, capped at ten, and deliberately not recorded in the caller's search history: this fires
     * on every keystroke, so recording it would fill somebody's history with every prefix of every word they
     * typed.
     */
    @GetMapping("/users/suggest")
    @PermitAnonymous(reason = "Autocomplete over the same gated candidate set as people search, capped at "
            + "10 and prefix-only. Consumes the same search budget, so it is not a cheaper way to enumerate.",
            enrichedWhenAuthenticated = true)
    public SearchResults suggestUsers(@RequestParam("q") String query,
                                      @RequestParam(name = "limit", defaultValue = "8") int limit) {
        return search.suggestUsers(CurrentPrincipal.get(), query, limit);
    }

    @GetMapping("/posts")
    @PermitAnonymous(reason = "Post search. The index pre-filters to non-private audiences and the content "
            + "gate then runs per candidate, so a FRIENDS post is returned only to a friend.",
            enrichedWhenAuthenticated = true)
    public SearchResults searchPosts(@RequestParam("q") String query,
                                     @RequestParam(name = "limit", defaultValue = "20") int limit,
                                     @RequestParam(name = "cursor", required = false) String cursor,
                                     @RequestParam(name = "since", required = false) String since,
                                     @RequestParam(name = "until", required = false) String until,
                                     @RequestParam(name = "hasMedia", required = false) Boolean hasMedia,
                                     @RequestParam(name = "sort", required = false) String sort) {
        return search.searchPosts(CurrentPrincipal.get(), query, limit, cursor,
                SearchFilters.PostFilters.parse(since, until, hasMedia, sort, false));
    }

    /**
     * Short videos and posts carrying a video, by caption and text.
     *
     * <p>Post search with the media filter fixed to video: a short video's caption is its companion post's body,
     * so both kinds are found, pre-filtered and gated by the one post path. Each hit is a {@code POST} hit whose
     * {@code mediaKind} says {@code SHORT_VIDEO} or {@code VIDEO}.
     */
    @GetMapping("/videos")
    @PermitAnonymous(reason = "Post search restricted to posts with video media, including short videos' "
            + "companion posts. The same audience pre-filter and per-candidate content gate as /search/posts, "
            + "so a FRIENDS video is returned only to a friend.",
            enrichedWhenAuthenticated = true)
    public SearchResults searchVideos(@RequestParam("q") String query,
                                      @RequestParam(name = "limit", defaultValue = "20") int limit,
                                      @RequestParam(name = "cursor", required = false) String cursor,
                                      @RequestParam(name = "since", required = false) String since,
                                      @RequestParam(name = "until", required = false) String until,
                                      @RequestParam(name = "hasMedia", required = false) Boolean hasMedia,
                                      @RequestParam(name = "sort", required = false) String sort) {
        return search.searchVideos(CurrentPrincipal.get(), query, limit, cursor,
                SearchFilters.PostFilters.parse(since, until, hasMedia, sort, true));
    }

    /**
     * Hashtags by prefix.
     *
     * <p>Ungated, correctly: a hashtag document holds a tag and a use count, with no author and no body. There
     * is nothing about any individual in it to withhold. The posts behind a tag are gated when fetched.
     */
    @GetMapping("/hashtags")
    @PermitAnonymous(reason = "A hashtag document contains a tag and a use count — no author, no body, "
            + "nothing about an individual. The posts carrying a tag are gated when they are fetched.")
    public SearchResults searchHashtags(@RequestParam("q") String query,
                                        @RequestParam(name = "limit", defaultValue = "10") int limit) {
        return search.searchHashtags(CurrentPrincipal.get(), query, limit);
    }

    /**
     * Trending terms.
     *
     * <p>Returns an empty list with a null {@code computedAt} until the trending computation has run.
     * Deliberately not backfilled from raw popularity: the highest-volume terms on any platform are the
     * permanent ones, so a volume-ordered list shows the same words every day and is worth nothing while
     * looking exactly like a working feature.
     */
    @GetMapping("/trending")
    @PermitAnonymous(reason = "Aggregate terms with no per-account content. Empty until the trending "
            + "computation has run, with computedAt null so a client can distinguish 'not available yet' "
            + "from 'nothing is trending'.")
    public SearchService.Trending trending(
            @RequestParam(name = "country", required = false) String countryCode,
            @RequestParam(name = "limit", defaultValue = "10") int limit) {
        return search.trending(countryCode, limit);
    }

    /** The caller's own recent searches, newest first. */
    @GetMapping("/recent")
    @RequiresPermission(Permission.USERS_SEARCH_HISTORY_READ_OWN)
    public List<SearchService.Recent> recent() {
        return search.recentQueries(CurrentPrincipal.require());
    }

    /**
     * Clears the caller's search history.
     *
     * <p>A first-class operation rather than a side effect of deleting the account. A search history is
     * usually the most sensitive thing we hold about somebody, and erasing it must not require erasing
     * everything else.
     */
    @DeleteMapping("/recent")
    @RequiresPermission(Permission.USERS_SEARCH_HISTORY_CLEAR_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void clearRecent() {
        search.clearRecentQueries(CurrentPrincipal.require());
    }
}
