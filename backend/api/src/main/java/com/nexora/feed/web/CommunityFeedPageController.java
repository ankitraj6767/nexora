package com.nexora.feed.web;

import com.nexora.feed.api.CommunityFeedPage;
import com.nexora.feed.domain.CommunityFeedPageService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Additive signed continuation for the current member Communities feed. */
@RestController
@RequestMapping("/api/v1/feed/communities/page")
public class CommunityFeedPageController {
    private final CommunityFeedPageService pages;

    public CommunityFeedPageController(CommunityFeedPageService pages) {
        this.pages = pages;
    }

    @GetMapping
    @RequiresPermission(Permission.FEED_READ_OWN)
    public CommunityFeedPage communityFeedPage(@RequestParam(name = "limit", defaultValue = "20") int limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return pages.read(CurrentPrincipal.require(), cursor, limit);
    }
}
