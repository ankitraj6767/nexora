package com.nexora.posts.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.HashtagFollowService;
import com.nexora.posts.domain.PostService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * A hashtag's page: its header and its timeline.
 *
 * <p>Separate from {@link HashtagFollowController}, which is the caller's own follow state; these are reads about
 * the tag. The tag in the path is normalised exactly as it is there — without its {@code #} (a leading {@code %23}
 * is tolerated), lower-cased, letters, decimal digits and underscores, with non-spacing or spacing combining
 * marks attached to a letter or another accepted mark. At least one letter is required, so {@code /hashtags/Cricket} and
 * {@code /hashtags/cricket} are the same page. A tag T&amp;S has blocked is {@code 404} on both routes.
 */
@RestController
@RequestMapping("/api/v1/hashtags")
public class HashtagController {

    private final HashtagFollowService hashtags;
    private final PostService posts;

    public HashtagController(HashtagFollowService hashtags, PostService posts) {
        this.hashtags = hashtags;
        this.posts = posts;
    }

    /**
     * {@code {tag, following, postCount}}. {@code postCount} is approximate (every publication ever carrying the tag,
     * deletions not subtracted); {@code following} is absent for an anonymous caller.
     */
    @GetMapping("/{tag}")
    @PermitAnonymous(reason = "A hashtag header links from public posts and search, like the public timeline it "
            + "heads. It carries the tag, an aggregate count and — only for a signed-in caller — whether they follow "
            + "it; there is no list of followers and no per-account data.",
            enrichedWhenAuthenticated = true)
    public HashtagFollowService.HashtagSummary summary(@PathVariable String tag) {
        return hashtags.summary(CurrentPrincipal.get(), tag);
    }

    /**
     * Posts carrying the tag, newest first, as a cursor page. Gated per post exactly like the other post lists; see
     * {@code PostService#hashtagTimeline}.
     */
    @GetMapping("/{tag}/posts")
    @PermitAnonymous(reason = "The signed-out view of a tag mirrors /posts/public: an anonymous caller's candidate "
            + "query selects audience=PUBLIC only, and every post is still gated individually (blocks, labels, "
            + "container). A signed-in caller sees what the audience and gate admit for them.",
            enrichedWhenAuthenticated = true)
    public Page<PostView> timeline(
            @PathVariable String tag,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.hashtagTimeline(CurrentPrincipal.get(), tag, cursor, limit);
    }
}
