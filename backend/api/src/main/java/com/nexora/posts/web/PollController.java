package com.nexora.posts.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PollView;
import com.nexora.posts.domain.PollService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * Casting and withdrawing a poll vote.
 *
 * <p>{@code PollService} has carried the voting logic since polls shipped; nothing mapped it, so every client
 * rendered polls read-only. These two routes are that mapping and nothing else — every rule (the post's
 * privacy gate, the per-poll lock, option ownership, single-choice enforcement, closed polls) lives in the
 * service, where the tests pin it.
 *
 * <h2>{@code PUT}, not {@code POST}</h2>
 * The request describes the voter's whole ballot and replaces any previous one, so sending it twice leaves the
 * same state. That is a {@code PUT} by definition, and it makes a client retry after a lost response safe
 * without an {@code Idempotency-Key}.
 *
 * <h2>Why {@code posts:post:read}</h2>
 * Voting is an interaction with a post the caller can already see, gated by exactly that post's audience. A
 * separate vote permission would be one more grant every role needs and none would ever be refused.
 */
@RestController
@RequestMapping("/api/v1/posts/{postId}/polls/{pollId}")
public class PollController {

    private final PollService polls;

    public PollController(PollService polls) {
        this.polls = polls;
    }

    /** Casts or replaces the caller's ballot and returns the poll as the caller now sees it. */
    @PutMapping("/vote")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public PollView vote(@PathVariable UUID postId,
                         @PathVariable UUID pollId,
                         @Valid @RequestBody VoteRequest request) {
        return polls.vote(CurrentPrincipal.require(), postId, pollId, request.optionIds());
    }

    /** Withdraws the caller's ballot. Idempotent: withdrawing without having voted succeeds. */
    @DeleteMapping("/vote")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public PollView withdraw(@PathVariable UUID postId, @PathVariable UUID pollId) {
        return polls.withdraw(CurrentPrincipal.require(), postId, pollId);
    }

    /** @param optionIds the full ballot; one id for a single-choice poll */
    public record VoteRequest(@NotEmpty @Size(max = 12) List<UUID> optionIds) {
    }
}
