package com.nexora.socialgraph.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.socialgraph.domain.InviteLinkService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.UUID;

/**
 * The caller's own invite links. The anonymous preview of a link ({@code GET /api/v1/invites/{token}}) is served by
 * {@code profiles}, which owns the face and name it shows.
 */
@RestController
@RequestMapping("/api/v1/invites")
public class InviteController {

    private final InviteLinkService invites;

    public InviteController(InviteLinkService invites) {
        this.invites = invites;
    }

    /** Mints a link. The token is in this response and never again. 20 a day. */
    @PostMapping
    @RequiresPermission(Permission.USERS_INVITE_WRITE_OWN)
    @ResponseStatus(HttpStatus.CREATED)
    public InviteLinkService.CreatedInvite create(@Valid @RequestBody(required = false) CreateInviteRequest request) {
        CreateInviteRequest body = request == null ? new CreateInviteRequest(null, null) : request;
        return invites.create(CurrentPrincipal.require(), body.maxUses(), body.expiresAt());
    }

    /** The caller's links, newest first, with use counts. */
    @GetMapping
    @RequiresPermission(Permission.USERS_INVITE_WRITE_OWN)
    public Page<InviteLinkService.InviteView> list(@RequestParam(name = "cursor", required = false) String cursor,
                                               @RequestParam(name = "limit", required = false) Integer limit) {
        return invites.list(CurrentPrincipal.require(), cursor, limit);
    }

    /** Revokes a link. Idempotent; from then on it previews and redeems exactly like a link that never existed. */
    @DeleteMapping("/{inviteId}")
    @RequiresPermission(Permission.USERS_INVITE_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(@PathVariable UUID inviteId) {
        invites.revoke(CurrentPrincipal.require(), inviteId);
    }

    /**
     * @param maxUses   1–1000; absent for unlimited
     * @param expiresAt between an hour and a year from now; absent for no expiry
     */
    public record CreateInviteRequest(@Min(1) @Max(1000) Integer maxUses, Instant expiresAt) {
    }
}
