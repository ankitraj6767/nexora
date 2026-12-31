package com.nexora.feed.web;

import com.nexora.feed.api.RankedHomePage;
import com.nexora.feed.domain.RankedHomeContinuationService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Additive, bounded ranked HOME continuation; legacy timestamp feeds remain separate. */
@RestController
@RequestMapping("/api/v1/feed/home/page")
public class RankedHomePageController {
    private final RankedHomeContinuationService feed;

    public RankedHomePageController(RankedHomeContinuationService feed) {
        this.feed = feed;
    }

    @GetMapping
    @RequiresPermission(Permission.FEED_READ_OWN)
    public RankedHomePage rankedHomePage(@RequestParam(name = "limit", defaultValue = "20") int limit,
                                         @RequestParam(name = "cursor", required = false) String cursor) {
        return feed.read(CurrentPrincipal.require(), cursor, limit);
    }
}
