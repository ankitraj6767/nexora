package com.nexora.stories.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.privacy.api.Audience;
import com.nexora.stories.api.StoryHighlightDetail;
import com.nexora.stories.api.StoryHighlightView;
import com.nexora.stories.domain.StoryHighlightRules;
import com.nexora.stories.domain.StoryHighlightService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * Story highlights: the stories an account keeps on its profile after their day.
 *
 * <p>Like every story route, nothing here is anonymous. Reads are gated by profile visibility and blocks for the
 * row, and every item is re-gated at read time — see {@link StoryHighlightService}. Writes act only on the
 * caller's own highlights and own stories, checked by ownership rather than by a role; a highlight or story that
 * is not the caller's answers {@code 404 STORY_NOT_FOUND}.
 *
 * <p>Permissions reuse the story set: reading is {@code POSTS_STORY_READ}, arranging is
 * {@code POSTS_STORY_CREATE} (it is authoring what your profile shows), and removing a highlight is
 * {@code POSTS_STORY_DELETE_OWN}.
 */
@RestController
@RequestMapping("/api/v1/stories")
public class StoryHighlightController {

    private final StoryHighlightService highlights;

    public StoryHighlightController(StoryHighlightService highlights) {
        this.highlights = highlights;
    }

    // ------------------------------------------------------------------ read

    /** One account's highlights in profile order, gated for the caller. Bounded, so not paginated. */
    @GetMapping("/users/{userId}/highlights")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public List<StoryHighlightView> list(@PathVariable UUID userId) {
        return highlights.list(CurrentPrincipal.require(), userId);
    }

    /** One highlight with the stories in it the caller may see, in the owner's order. */
    @GetMapping("/highlights/{highlightId}")
    @RequiresPermission(Permission.POSTS_STORY_READ)
    public StoryHighlightDetail get(@PathVariable UUID highlightId) {
        return highlights.detail(CurrentPrincipal.require(), highlightId);
    }

    // ------------------------------------------------------------------ write

    @PostMapping("/highlights")
    @RequiresPermission(Permission.POSTS_STORY_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public StoryHighlightView create(@Valid @RequestBody CreateHighlightRequest request) {
        return highlights.create(CurrentPrincipal.require(), new StoryHighlightService.CreateCommand(
                request.title(), request.audience(), request.storyIds(), request.coverStoryId()));
    }

    /** Renames, re-audiences or re-covers. Absent fields are unchanged. */
    @PatchMapping("/highlights/{highlightId}")
    @RequiresPermission(Permission.POSTS_STORY_CREATE)
    public StoryHighlightView update(@PathVariable UUID highlightId,
                                     @Valid @RequestBody UpdateHighlightRequest request) {
        return highlights.update(CurrentPrincipal.require(), highlightId, new StoryHighlightService.UpdateCommand(
                request.title(), request.audience(), request.coverStoryId(), request.clearCover()));
    }

    /** Sets the profile order. Must list every one of the caller's highlights once. */
    @PutMapping("/highlights/order")
    @RequiresPermission(Permission.POSTS_STORY_CREATE)
    public List<StoryHighlightView> reorder(@Valid @RequestBody ReorderHighlightsRequest request) {
        return highlights.reorder(CurrentPrincipal.require(), request.highlightIds());
    }

    @DeleteMapping("/highlights/{highlightId}")
    @RequiresPermission(Permission.POSTS_STORY_DELETE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID highlightId) {
        highlights.delete(CurrentPrincipal.require(), highlightId);
    }

    /** Adds one of the caller's stories (live or from the archive) to the end of a highlight. Idempotent. */
    @PostMapping("/highlights/{highlightId}/stories")
    @RequiresPermission(Permission.POSTS_STORY_CREATE)
    public StoryHighlightView addStory(@PathVariable UUID highlightId,
                                       @Valid @RequestBody AddHighlightStoryRequest request) {
        return highlights.addStory(CurrentPrincipal.require(), highlightId, request.storyId());
    }

    /** Takes a story out of a highlight. The story itself is untouched. Idempotent. */
    @DeleteMapping("/highlights/{highlightId}/stories/{storyId}")
    @RequiresPermission(Permission.POSTS_STORY_CREATE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeStory(@PathVariable UUID highlightId, @PathVariable UUID storyId) {
        highlights.removeStory(CurrentPrincipal.require(), highlightId, storyId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param audience     null means {@code FOLLOWERS}
     * @param storyIds     the caller's own stories, in the order they should play
     * @param coverStoryId optional; one of {@code storyIds}
     */
    public record CreateHighlightRequest(
            @NotBlank @Size(max = StoryHighlightRules.TITLE_MAX) String title,
            Audience audience,
            @NotEmpty @Size(max = StoryHighlightRules.MAX_ITEMS_PER_HIGHLIGHT) List<UUID> storyIds,
            UUID coverStoryId
    ) {
    }

    /** @param clearCover true resets the cover to the first story the viewer may see */
    public record UpdateHighlightRequest(
            @Size(max = StoryHighlightRules.TITLE_MAX) String title,
            Audience audience,
            UUID coverStoryId,
            Boolean clearCover
    ) {
    }

    public record ReorderHighlightsRequest(
            @NotNull @Size(max = StoryHighlightRules.MAX_HIGHLIGHTS_PER_OWNER) List<UUID> highlightIds
    ) {
    }

    public record AddHighlightStoryRequest(@NotNull UUID storyId) {
    }
}
