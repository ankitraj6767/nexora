package com.nexora.posts.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.domain.HashtagFollowService;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Following hashtags.
 *
 * <p>{@code PUT} and {@code DELETE} on one resource rather than {@code POST /follow} and {@code POST /unfollow}:
 * following is a state, both calls are idempotent, and each returns the state it left behind so a client never
 * has to guess which way a double tap resolved.
 *
 * <p>The tag in the path is the tag without its {@code #}, URL-encoded; a leading {@code %23} is tolerated. It is
 * normalised exactly as post text is scanned (lower-cased, letters, decimal digits and underscores, with
 * non-spacing or spacing combining marks attached to a letter or another accepted mark, at least one letter),
 * so following {@code #Cricket} follows the tag posts are counted under.
 */
@RestController
@RequestMapping("/api/v1")
public class HashtagFollowController {

    private final HashtagFollowService follows;

    public HashtagFollowController(HashtagFollowService follows) {
        this.follows = follows;
    }

    /** Follows a tag. A blocked tag answers {@code 404}, the same as it does in search. */
    @PutMapping("/hashtags/{tag}/follow")
    @RequiresPermission(Permission.POSTS_HASHTAG_FOLLOW_OWN)
    public HashtagFollowService.FollowState follow(@PathVariable String tag) {
        return follows.follow(CurrentPrincipal.require(), tag);
    }

    /** Unfollows a tag. Idempotent, and never rate limited. */
    @DeleteMapping("/hashtags/{tag}/follow")
    @RequiresPermission(Permission.POSTS_HASHTAG_FOLLOW_OWN)
    public HashtagFollowService.FollowState unfollow(@PathVariable String tag) {
        return follows.unfollow(CurrentPrincipal.require(), tag);
    }

    /**
     * The caller's own followed tags, most recent first.
     *
     * <p>Own-only by construction: there is no route to another account's tags, and no count of a tag's
     * followers anywhere. Who follows a tag is a question this product does not answer.
     */
    @GetMapping("/users/me/hashtags")
    @RequiresPermission(Permission.POSTS_HASHTAG_FOLLOW_OWN)
    public Page<HashtagFollowService.FollowedHashtag> followed(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return follows.followed(CurrentPrincipal.require(), cursor, limit);
    }
}
