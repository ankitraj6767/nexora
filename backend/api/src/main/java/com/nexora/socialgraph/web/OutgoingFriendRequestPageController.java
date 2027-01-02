package com.nexora.socialgraph.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.socialgraph.domain.OutgoingFriendRequestPageService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Additive full-precision continuation for the existing own outgoing friend-request queue. */
@RestController
@RequestMapping("/api/v1/graph/friend-requests/outgoing")
public class OutgoingFriendRequestPageController {
    private final OutgoingFriendRequestPageService outgoing;

    public OutgoingFriendRequestPageController(OutgoingFriendRequestPageService outgoing) {
        this.outgoing = outgoing;
    }

    @GetMapping("/page")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    public Page<FriendRequestController.RequestView> outgoingFriendRequestsPage(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return outgoing.read(CurrentPrincipal.require(), cursor, limit)
                .map(FriendRequestController.RequestView::outgoing);
    }
}
