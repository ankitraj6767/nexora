package com.nexora.posts.web;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.CommunityRemovalReason;
import com.nexora.posts.domain.CommunityPostRemovalService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * A community's moderators remove a published post from the community (V1078).
 *
 * <p>Served by {@code posts} under the community's path, as pins are ({@link CommunityPinController}): the row is a
 * post and {@code communities} must not import {@code posts}. The rules are {@link CommunityPostRemovalService}'s.
 */
@RestController
@RequestMapping("/api/v1")
public class CommunityPostRemovalController {

    private final CommunityPostRemovalService removals;

    public CommunityPostRemovalController(CommunityPostRemovalService removals) {
        this.removals = removals;
    }

    /**
     * Removes a published post from the community. Moderator or owner, outranking the author; idempotent.
     *
     * <p>A body on a {@code DELETE}, as {@code DELETE /communities/{id}/members/{memberId}} has: the reason is
     * required, and the note is moderator-written text that must not travel in a query string (and so in access
     * logs). The post stays readable by its author, marked removed; everybody else stops seeing it.
     */
    @DeleteMapping("/communities/{communityId}/posts/{postId}")
    @RequiresPermission(value = Permission.COMMUNITIES_POST_MODERATE_MODERATOR, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void remove(@PathVariable UUID communityId, @PathVariable UUID postId,
                       @Valid @RequestBody RemovalRequest request) {
        CommunityRemovalReason reason = CommunityRemovalReason.parse(request.reason())
                .orElseThrow(() -> NexoraException.validation("reason", "INVALID_VALUE",
                        "That isn't one of the removal reasons."));
        removals.remove(CurrentPrincipal.require(), communityId, postId, reason, request.note());
    }

    /**
     * @param reason one of {@link CommunityRemovalReason}; shown to the author
     * @param note   optional, for co-moderators only — written to the community's moderation log, never shown to the
     *               author
     */
    public record RemovalRequest(
            @NotBlank String reason,
            @Size(max = CommunityPostRemovalService.NOTE_MAX) String note
    ) {
    }
}
