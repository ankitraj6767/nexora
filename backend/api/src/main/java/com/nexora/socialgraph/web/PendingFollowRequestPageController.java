package com.nexora.socialgraph.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.socialgraph.domain.PendingFollowRequestPageService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Additive full-precision continuation for the existing own pending follow approval queue. */
@RestController
@RequestMapping("/api/v1/graph/follow-requests")
public class PendingFollowRequestPageController {
    private final PendingFollowRequestPageService pending;

    public PendingFollowRequestPageController(PendingFollowRequestPageService pending) {
        this.pending = pending;
    }

    @GetMapping("/page")
    @RequiresPermission(Permission.USERS_FOLLOW_WRITE_OWN)
    public Page<GraphController.PendingFollowView> pendingFollowRequestsPage(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return pending.read(CurrentPrincipal.require(), cursor, limit)
                .map(row -> new GraphController.PendingFollowView(row.getId(), row.getFollowerId(),
                        row.getCreatedAt()));
    }
}
