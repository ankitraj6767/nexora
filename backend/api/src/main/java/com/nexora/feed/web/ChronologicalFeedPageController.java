package com.nexora.feed.web;

import com.nexora.feed.api.ChronologicalFeedPage;
import com.nexora.feed.domain.ChronologicalFeedPageService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Additive signed continuation for the strictly chronological relationship feeds. */
@RestController
@RequestMapping("/api/v1/feed")
public class ChronologicalFeedPageController {
    private final ChronologicalFeedPageService pages;

    public ChronologicalFeedPageController(ChronologicalFeedPageService pages) {
        this.pages = pages;
    }

    @GetMapping("/following/page")
    @RequiresPermission(Permission.FEED_READ_OWN)
    public ChronologicalFeedPage chronologicalFollowingPage(@RequestParam(name="limit", defaultValue="20") int limit,
            @RequestParam(name="cursor", required=false) String cursor) {
        return pages.read(CurrentPrincipal.require(), ChronologicalFeedPage.Kind.FOLLOWING, cursor, limit);
    }

    @GetMapping("/friends/page")
    @RequiresPermission(Permission.FEED_READ_OWN)
    public ChronologicalFeedPage chronologicalFriendsPage(@RequestParam(name="limit", defaultValue="20") int limit,
            @RequestParam(name="cursor", required=false) String cursor) {
        return pages.read(CurrentPrincipal.require(), ChronologicalFeedPage.Kind.FRIENDS, cursor, limit);
    }
}
