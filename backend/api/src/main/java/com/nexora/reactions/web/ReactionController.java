package com.nexora.reactions.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.domain.ReactionService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Reactions on any reactable target.
 *
 * <h2>{@code PUT}, not {@code POST}</h2>
 * Reacting sets a state — "my reaction to this is LOVE" — rather than appending an event. That makes it
 * idempotent, which matters more here than on almost any other endpoint: reactions are tapped on flaky mobile
 * connections, and a retry must converge rather than produce a duplicate or a conflict the user cannot act on.
 * Reacting with the type you already have returns success, not {@code 409}.
 *
 * <p>{@code DELETE} is idempotent for the same reason: removing a reaction you do not have is the state you
 * asked for, so it succeeds.
 */
@RestController
@RequestMapping("/api/v1/reactions")
public class ReactionController {

    private final ReactionService reactions;

    public ReactionController(ReactionService reactions) {
        this.reactions = reactions;
    }

    /**
     * Sets or replaces the caller's reaction.
     *
     * @return the fresh totals and the caller's own reaction
     */
    @PutMapping("/{targetType}/{targetId}")
    @RequiresPermission(Permission.POSTS_REACTION_WRITE)
    public ReactionStateResponse react(@PathVariable ReactionTarget targetType,
                                       @PathVariable UUID targetId,
                                       @Valid @RequestBody ReactRequest request) {
        return ReactionStateResponse.of(reactions.react(
                CurrentPrincipal.require(), targetType, targetId, request.reactionType()));
    }

    @DeleteMapping("/{targetType}/{targetId}")
    @RequiresPermission(Permission.POSTS_REACTION_WRITE)
    public ReactionStateResponse unreact(@PathVariable ReactionTarget targetType,
                                         @PathVariable UUID targetId) {
        return ReactionStateResponse.of(reactions.unreact(
                CurrentPrincipal.require(), targetType, targetId));
    }

    /**
     * Totals for a target, plus the caller's own reaction when signed in.
     *
     * <p>Anonymous readers get the totals for anything they can see, because a reaction count is part of a
     * public post. {@code ownReaction} is simply null for them.
     */
    @GetMapping("/{targetType}/{targetId}")
    @PermitAnonymous(reason = "Reaction counts are part of any content the viewer can already see; the "
            + "target's own privacy gate decides whether that is anything at all.",
            enrichedWhenAuthenticated = true)
    public ReactionStateResponse state(@PathVariable ReactionTarget targetType,
                                       @PathVariable UUID targetId) {
        return ReactionStateResponse.of(reactions.state(
                CurrentPrincipal.get(), targetType, targetId));
    }

    /**
     * Who reacted.
     *
     * <p>Returns ids only, and requires authentication. A public reaction list would be a convenient
     * directory of accounts on any popular post, so the caller must be signed in and the ids are hydrated
     * through the privacy gate by the profile endpoint — which will withhold anyone who is not visible to
     * them.
     */
    @GetMapping("/{targetType}/{targetId}/actors")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public List<UUID> actors(@PathVariable ReactionTarget targetType,
                             @PathVariable UUID targetId,
                             @RequestParam(name = "type", required = false) String reactionType) {
        return reactions.actors(CurrentPrincipal.require(), targetType, targetId, reactionType);
    }

    /**
     * Who reacted, paged: {@code {items: [{userId, reactionType, reactedAt}], nextCursor, totalCount}}.
     *
     * <p>A new path rather than a flag on {@code /actors}, so each route has exactly one response shape — a
     * {@code ?paged=true} that turned a bare array into an object would be one URL with two schemas, which is the
     * surprising version for a generated client. {@code /actors} is unchanged for existing clients.
     *
     * <p>Same gate and the same absence of per-actor filtering as {@code /actors}: the target's privacy gate decides
     * whether the caller may see the list at all, and each id is hydrated through the profile endpoint's gate.
     * {@code totalCount} is filled on the first page only (it is a count query) and null after.
     */
    @GetMapping("/{targetType}/{targetId}/actors/page")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public Page<ReactionService.ReactionActor> actorsPage(
            @PathVariable ReactionTarget targetType,
            @PathVariable UUID targetId,
            @RequestParam(name = "type", required = false) String reactionType,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return reactions.actorsPage(CurrentPrincipal.require(), targetType, targetId, reactionType, cursor, limit);
    }

    /** @param reactionType a key from {@code GET /api/v1/meta/reaction-types}, never a hardcoded string */
    public record ReactRequest(@NotBlank @Size(max = 24) String reactionType) {
    }

    /**
     * @param total       across every type
     * @param breakdown   per type, non-zero entries only
     * @param ownReaction the caller's own reaction key, or null
     */
    public record ReactionStateResponse(long total, Map<String, Long> breakdown, String ownReaction) {
        static ReactionStateResponse of(ReactionService.ReactionState state) {
            return new ReactionStateResponse(state.total(), state.breakdown(), state.ownReaction());
        }
    }
}
