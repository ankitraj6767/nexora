package com.nexora.recommendations.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.recommendations.api.RecommendationDomain;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.recommendations.domain.RecommendationService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.util.List;
import java.util.UUID;

/**
 * Suggestions: who to follow, what to join, what to watch.
 *
 * <h2>Heuristic, and the API says so</h2>
 * Every score here is a weighted sum of graph facts — mutual friends, reciprocal follows, shared communities,
 * recency and view count. There is no model. {@code recommendations_feature} exists in the schema and is
 * deliberately unwritten, because a feature store nothing reads is a table that looks like machine learning and is
 * not. Brief §48 asks for heuristics first and for the architecture to admit a model later; this is that, stated
 * rather than implied.
 *
 * <h2>Authenticated only, and own-account only</h2>
 * There is no parameter for whose recommendations to read. A suggestion set is derived from somebody's entire social
 * graph, so it is one of the most revealing objects the product can produce about them — and an absent parameter is
 * a stronger control than a permission check.
 */
@RestController
@RequestMapping("/api/v1/recommendations")
public class RecommendationController {

    /** The window the quality report covers. Fixed, so two operators comparing numbers are comparing the same ones. */
    private static final Duration QUALITY_WINDOW = Duration.ofDays(7);

    private final RecommendationService recommendations;

    public RecommendationController(RecommendationService recommendations) {
        this.recommendations = recommendations;
    }

    /**
     * People you may know.
     *
     * <p>Built from mutual friends, reciprocal follows and shared communities — never from an uploaded address book,
     * which has its own consented flow, and never from location. Each entry carries a {@code reasonCode} the client
     * renders, because a suggestion nobody can explain is one nobody can steer.
     */
    @GetMapping("/people")
    @RequiresPermission(Permission.RECOMMENDATIONS_READ_OWN)
    public List<RecommendationView> people(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return recommendations.forDomain(CurrentPrincipal.require(), RecommendationDomain.PEOPLE,
                limit);
    }

    /** Communities to join, from what the viewer's own connections are in. Private communities never appear. */
    @GetMapping("/communities")
    @RequiresPermission(Permission.RECOMMENDATIONS_READ_OWN)
    public List<RecommendationView> communities(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return recommendations.forDomain(CurrentPrincipal.require(),
                RecommendationDomain.COMMUNITIES, limit);
    }

    /**
     * Creators to follow.
     *
     * <p>Shares the {@code PEOPLE} generator today, and is a separate route because the two answer different
     * questions and will diverge: a person is suggested because you probably know them, a creator because you
     * probably want to read them. Naming the route now means the divergence is a service change rather than a client
     * release.
     */
    @GetMapping("/creators")
    @RequiresPermission(Permission.RECOMMENDATIONS_READ_OWN)
    public List<RecommendationView> creators(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return recommendations.forDomain(CurrentPrincipal.require(), RecommendationDomain.CREATORS,
                limit);
    }

    /**
     * Interest topics to add, from the vocabulary at {@code GET /api/v1/interests}.
     *
     * <p>{@code candidateId} is the topic's id. Topics the viewer already chose or dismissed never appear. A topic
     * whose hashtags the viewer already follows comes first with {@code reasonCode = MATCHES_INTEREST} and the
     * number of those tags as {@code reasonDetail}; the rest follow in the vocabulary's curated order with
     * {@code FALLBACK_POPULAR}. Choosing one is {@code PUT /api/v1/users/me/interests}; dismissing is the usual
     * {@code POST /recommendations/TOPICS/{id}/dismiss}.
     */
    @GetMapping("/topics")
    @RequiresPermission(Permission.RECOMMENDATIONS_READ_OWN)
    public List<RecommendationView> topics(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return recommendations.forDomain(CurrentPrincipal.require(), RecommendationDomain.TOPICS, limit);
    }

    /**
     * Recommended public posts from accounts the viewer does not follow (brief §48), cursor-paged.
     *
     * <p>Candidates: authors the viewer's follows follow, hashtags the viewer follows or engaged with (their own
     * reactions and comments on public posts), communities they are in, and globally engaging posts as the
     * fallback — all public, from the last {@code nexora.recommendations.posts.lookback-days} days. Excludes the
     * viewer's own and followed authors, blocked, muted and restricted authors, hidden or "not interested" posts
     * and authors, dismissed posts, keyword-muted posts, reach-limited posts and any moderation label the viewer's
     * sensitive-content setting (or age) does not admit; at most two posts per author per page. With
     * {@code privacy.data.personalised_recommendations} off, only global candidates, ranked by velocity and content
     * language ({@code personalised: false}). Heuristic: a weighted formula, no model.
     *
     * <p>{@code items[].candidateId} is a post id; hydrate through the posts routes — or read
     * {@code GET /feed/discover}, which serves the same pipeline already hydrated. Pass {@code nextCursor} as
     * {@code before}; null is the end. Dismiss with {@code POST /recommendations/POSTS/{postId}/dismiss}, which
     * also records feed's {@code NOT_INTERESTED}.
     */
    @GetMapping("/posts")
    @RequiresPermission(Permission.RECOMMENDATIONS_READ_OWN)
    public RecommendationService.PostPage posts(
            @RequestParam(name = "before", required = false) java.time.Instant before,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return recommendations.posts(CurrentPrincipal.require(), before, limit);
    }

    /** Short videos, from recent public uploads by accounts the viewer does not follow. */
    @GetMapping("/short-videos")
    @RequiresPermission(Permission.RECOMMENDATIONS_READ_OWN)
    public List<RecommendationView> shortVideos(
            @RequestParam(name = "limit", required = false) Integer limit) {
        return recommendations.forDomain(CurrentPrincipal.require(),
                RecommendationDomain.SHORT_VIDEOS, limit);
    }

    /**
     * Records that the viewer acted on a suggestion.
     *
     * <p>Client-reported rather than inferred from the follow itself, deliberately: a follow has many origins, and
     * attributing every one to the recommender would make the accept rate meaningless.
     */
    @PostMapping("/{domain}/{candidateId}/accept")
    @RequiresPermission(Permission.RECOMMENDATIONS_FEEDBACK_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void accept(@PathVariable RecommendationDomain domain, @PathVariable UUID candidateId) {
        recommendations.accept(CurrentPrincipal.require(), domain, candidateId);
    }

    /**
     * Not interested.
     *
     * <p>Suppresses the candidate from future sets as well as removing it from the current one — the suppression is
     * the point. A dismissal that only hid one card would bring the same suggestion back on the next refresh.
     */
    @PostMapping("/{domain}/{candidateId}/dismiss")
    @RequiresPermission(Permission.RECOMMENDATIONS_FEEDBACK_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void dismiss(@PathVariable RecommendationDomain domain, @PathVariable UUID candidateId) {
        recommendations.dismiss(CurrentPrincipal.require(), domain, candidateId);
    }

    /**
     * Accept and dismiss rates per domain, over the last seven days. Operators only.
     *
     * <p>Reports both, always. A recommender whose accept rate rises while its dismiss rate rises faster is getting
     * worse, and that is invisible if only one number is published — brief §47.
     */
    @GetMapping("/quality")
    @RequiresPermission(Permission.ANALYTICS_METRIC_READ_AGGREGATE)
    public List<RecommendationService.DomainQuality> quality() {
        return recommendations.quality(QUALITY_WINDOW);
    }

    /** @param candidateId what was accepted or dismissed — a user, community or video id */
    public record FeedbackRequest(@NotNull UUID candidateId) {
    }
}
