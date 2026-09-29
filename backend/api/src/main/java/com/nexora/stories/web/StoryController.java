package com.nexora.stories.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.privacy.api.Audience;
import com.nexora.stories.api.StoryKind;
import com.nexora.stories.api.StoryPollResults;
import com.nexora.stories.api.StoryReplyView;
import com.nexora.stories.api.StoryTrayEntry;
import com.nexora.stories.api.StoryView;
import com.nexora.stories.api.StoryViewerView;
import com.nexora.stories.domain.StoryEntity;
import com.nexora.stories.domain.StoryPollService;
import com.nexora.stories.domain.StoryReplyService;
import com.nexora.stories.domain.StoryService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Stories: posting them, watching them, and seeing who watched.
 *
 * <h2>Nothing here is anonymous, and that is a departure from posts</h2>
 * Every route requires a session, including reads. A post can be {@code PUBLIC} and open in a shared link
 * without an account; a story cannot, because the whole format is built around the author knowing who watched.
 * An anonymous view would either go unrecorded — making the viewer list quietly incomplete — or be recorded
 * against nobody, which is a row the author cannot interpret. Refusing the read is the honest option.
 *
 * <p>The consequence is that {@code PUBLIC} on a story means "anybody with an account", not "anybody". That is
 * a narrower promise than the same word makes on a post and it is documented on {@link StoryEntity}.
 */
@RestController
@RequestMapping("/api/v1")
public class StoryController {

    private final StoryService stories;
    private final StoryPollService polls;
    private final StoryReplyService replies;

    public StoryController(StoryService stories, StoryPollService polls, StoryReplyService replies) {
        this.stories = stories;
        this.polls = polls;
        this.replies = replies;
    }

    // ------------------------------------------------------------------ tray

    /**
     * The story tray, grouped by author.
     *
     * <p>Returns rows rather than frames: a tray of thirty authors would otherwise mint a signed media URL for
     * every frame the viewer will mostly never open. Frames come from
     * {@link #byAuthor} when a row is tapped.
     */
    @GetMapping("/stories/tray")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public List<StoryTrayEntry> tray() {
        return stories.tray(CurrentPrincipal.require());
    }

    // ------------------------------------------------------------------ read

    /** One author's live stories, oldest first, which is the order they are watched in. */
    @GetMapping("/stories/users/{userId}")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public List<StoryView> byAuthor(@PathVariable UUID userId) {
        return stories.byAuthor(CurrentPrincipal.require(), userId);
    }

    /**
     * One story.
     *
     * <p>Exists for a deep link — a mention notification points at a specific frame, not at a set. Denies with
     * {@code 410 STORY_EXPIRED} for a story that ran out and {@code 404 STORY_NOT_FOUND} for one that was never
     * visible to this viewer, because those are different facts and a client should stop on one and not the
     * other.
     */
    @GetMapping("/stories/{storyId}")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public StoryView get(@PathVariable UUID storyId) {
        return stories.get(CurrentPrincipal.require(), storyId);
    }

    /**
     * The caller's own archive, newest first.
     *
     * <p>No parameter for whose archive to read. That is the strongest form the restriction can take: a
     * permission check can be got wrong, an absent parameter cannot.
     */
    @GetMapping("/stories/archive")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public Page<StoryView> archive(@RequestParam(name = "limit", required = false) Integer limit,
                                   @RequestParam(name = "cursor", required = false) String cursor) {
        return stories.archive(CurrentPrincipal.require(), limit, cursor);
    }

    // ------------------------------------------------------------------ write

    @PostMapping("/stories")
    @RequiresPermission(Permission.POSTS_STORY_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public StoryView create(@Valid @RequestBody CreateStoryRequest request) {
        return stories.create(CurrentPrincipal.require(), new StoryService.CreateCommand(
                request.kind(), request.mediaAssetId(), request.textBody(), request.background(),
                request.audience(),
                request.stickers() == null ? List.of() : request.stickers().stream()
                        .map(sticker -> new StoryService.StickerCommand(sticker.kind(),
                                sticker.payload(), sticker.positionX(), sticker.positionY()))
                        .toList()));
    }

    /**
     * Records that the caller watched a story.
     *
     * <p>A separate call rather than a side effect of the read, because a read that writes cannot be cached,
     * cannot be retried safely, and cannot be served from a replica. Idempotent on (story, viewer).
     *
     * <p>{@code 204} rather than the updated story: the client already has the frame it is watching, and
     * returning it would make a fire-and-forget call carry a payload nobody reads.
     */
    @PostMapping("/stories/{storyId}/views")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void markViewed(@PathVariable UUID storyId,
                           @RequestBody(required = false) ViewRequest request) {
        stories.markViewed(CurrentPrincipal.require(), storyId,
                request != null && Boolean.TRUE.equals(request.completed()));
    }

    /** Who watched. Author only, enforced by ownership rather than by a role. */
    @GetMapping("/stories/{storyId}/viewers")
    @RequiresPermission(Permission.POSTS_STORY_VIEWERS_READ_OWN)
    public Page<StoryViewerView> viewers(@PathVariable UUID storyId,
                                         @RequestParam(name = "limit", required = false) Integer limit,
                                         @RequestParam(name = "cursor", required = false) String cursor) {
        return stories.viewers(CurrentPrincipal.require(), storyId, limit, cursor);
    }

    @DeleteMapping("/stories/{storyId}")
    @RequiresPermission(Permission.POSTS_STORY_DELETE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID storyId) {
        stories.delete(CurrentPrincipal.require(), storyId);
    }

    // ------------------------------------------------------------------ poll stickers

    /**
     * Votes in a story's poll sticker. One vote per person, not changeable; a repeat of the same answer is
     * idempotent. Returns the poll with its tally, which a voter may see.
     *
     * <p>{@code POSTS_STORY_READ}, the permission the frame itself needs — the same choice post polls make with
     * {@code POSTS_POST_READ}: answering a poll is part of watching the thing it is on.
     */
    @PutMapping("/stories/{storyId}/polls/{stickerId}/vote")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public StoryPollResults vote(@PathVariable UUID storyId, @PathVariable UUID stickerId,
                                 @Valid @RequestBody PollVoteRequest request) {
        return polls.vote(CurrentPrincipal.require(), storyId, stickerId, request.optionIndex());
    }

    // ------------------------------------------------------------------ replies

    /**
     * Replies to a story with a direct message to its author ("Replied to your story").
     *
     * <p>{@code MESSAGING_MESSAGE_SEND_MEMBER}, because what this creates is a message: an account that may not
     * send messages may not reply to stories either. The story gate and every messaging rule apply — see
     * {@link StoryReplyService}.
     */
    @PostMapping("/stories/{storyId}/replies")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_SEND_MEMBER)
    @ResponseStatus(HttpStatus.CREATED)
    public StoryReplyView reply(@PathVariable UUID storyId, @Valid @RequestBody StoryReplyRequest request) {
        return replies.reply(CurrentPrincipal.require(), storyId, request.body(), request.clientId());
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param kind     defaults to {@code TEXT}
     * @param audience null means the author's default post audience, narrowed to what a story permits
     */
    public record CreateStoryRequest(
            StoryKind kind,
            UUID mediaAssetId,
            @Size(max = StoryEntity.TEXT_MAX) String textBody,
            @Size(max = StoryEntity.BACKGROUND_MAX) String background,
            Audience audience,
            @Size(max = StoryService.MAX_STICKERS) List<StickerRequest> stickers
    ) {
    }

    /**
     * @param payload kind-specific. A {@code MENTION} carries {@code userId}; a {@code POLL} carries
     *                {@code question} and {@code options}
     */
    public record StickerRequest(
            @NotBlank String kind,
            Map<String, Object> payload,
            double positionX,
            double positionY
    ) {
    }

    /** @param completed whether the viewer watched to the end. Absent means a partial view */
    public record ViewRequest(Boolean completed) {
    }

    /** @param optionIndex zero-based index into the poll's {@code options} */
    public record PollVoteRequest(@NotNull Integer optionIndex) {
    }

    /**
     * @param body     the reply text
     * @param clientId optional correlation id, echoed on the message so an optimistic bubble reconciles
     */
    public record StoryReplyRequest(
            @NotBlank @Size(max = StoryReplyService.REPLY_MAX) String body,
            @Size(max = 64) String clientId
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "StoryReplyRequest[bodyLength=%d]".formatted(body == null ? 0 : body.length());
        }
    }
}
