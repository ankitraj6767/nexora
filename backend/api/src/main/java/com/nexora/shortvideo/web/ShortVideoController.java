package com.nexora.shortvideo.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.privacy.api.Audience;
import com.nexora.shortvideo.api.ShortVideoView;
import com.nexora.shortvideo.api.WatchEventType;
import com.nexora.shortvideo.domain.ShortVideoEntity;
import com.nexora.shortvideo.domain.ShortVideoService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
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

import java.util.List;
import java.util.UUID;

/**
 * The immersive short-video surface.
 *
 * <h2>Comments, reactions, bookmarks, reposts and reports are not here</h2>
 * Every {@link ShortVideoView} carries a {@code postId}, and those five actions go through the existing post
 * routes. That is the point of the companion post: the immersive player adds a scroll and a watch tracker, not a
 * parallel social model. Duplicating the routes here would mean a second reaction path, a second comment path
 * and a second report path — and the second copy of a safety route is the one that goes stale.
 *
 * <h2>Authenticated only</h2>
 * Including reads, for the same reason stories are: the surface records how each video was watched, and an
 * anonymous watch is a row no model can use. It also means {@code PUBLIC} here promises "anybody with an
 * account", which is narrower than the same word on a post.
 */
@RestController
@RequestMapping("/api/v1")
public class ShortVideoController {

    private final ShortVideoService videos;

    public ShortVideoController(ShortVideoService videos) {
        this.videos = videos;
    }

    /**
     * The immersive feed: <b>public videos, newest first</b>.
     *
     * <p>Deliberately not personalised, and named so in the docs rather than implied to be. Ranking this surface
     * needs watch telemetry, which this module has only just started collecting; a pseudo-personalised ordering
     * today would be a claim the data does not support. {@code recommendations} takes over when there is enough.
     */
    @GetMapping("/shortvideos/feed")
    @RequiresPermission(Permission.POSTS_SHORTVIDEO_READ)
    public Page<ShortVideoView> feed(@RequestParam(name = "limit", required = false) Integer limit,
                                     @RequestParam(name = "cursor", required = false) String cursor) {
        return videos.feed(CurrentPrincipal.require(), limit, cursor);
    }

    @GetMapping("/shortvideos/{itemId}")
    @RequiresPermission(Permission.POSTS_SHORTVIDEO_READ)
    public ShortVideoView get(@PathVariable UUID itemId) {
        return videos.get(CurrentPrincipal.require(), itemId);
    }

    @GetMapping("/shortvideos/users/{userId}")
    @RequiresPermission(Permission.POSTS_SHORTVIDEO_READ)
    public Page<ShortVideoView> byAuthor(@PathVariable UUID userId,
                                         @RequestParam(name = "limit", required = false) Integer limit,
                                         @RequestParam(name = "cursor", required = false) String cursor) {
        return videos.byAuthor(CurrentPrincipal.require(), userId, limit, cursor);
    }

    @PostMapping("/shortvideos")
    @RequiresPermission(Permission.POSTS_SHORTVIDEO_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public ShortVideoView publish(@Valid @RequestBody PublishRequest request) {
        return videos.publish(CurrentPrincipal.require(), new ShortVideoService.PublishCommand(
                request.mediaAssetId(), request.coverMediaId(), request.caption(),
                request.durationMs(), request.audience(), request.language()));
    }

    /**
     * Reports a batch of watch events and the current playback position.
     *
     * <p>Batched because a scrolling session produces dozens of events and one request per event would make the
     * player the chattiest thing in the product. Idempotent for counted events inside a ten-minute window, so a
     * client retrying after a dropped connection cannot inflate a view count.
     *
     * @return how many events were accepted, so a client can distinguish a deduplicated retry from a refusal
     */
    @PostMapping("/shortvideos/{itemId}/watch")
    @RequiresPermission(Permission.POSTS_SHORTVIDEO_READ)
    public WatchReceipt watch(@PathVariable UUID itemId, @Valid @RequestBody WatchRequest request) {
        int accepted = videos.recordWatch(CurrentPrincipal.require(), itemId,
                request.events() == null ? List.of() : request.events().stream()
                        .map(event -> new ShortVideoService.WatchCommand(event.type(),
                                event.watchedMs(), event.completionRatio(), event.replayIndex(),
                                event.autoplay() == null || event.autoplay(), event.metered()))
                        .toList(),
                request.positionMs());
        return new WatchReceipt(accepted);
    }

    @DeleteMapping("/shortvideos/{itemId}")
    @RequiresPermission(Permission.POSTS_POST_DELETE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID itemId) {
        videos.delete(CurrentPrincipal.require(), itemId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param durationMs measured by the client from the encoded file. Bounded by the schema at three minutes
     * @param audience   defaults to {@code PUBLIC}
     */
    public record PublishRequest(
            @NotNull UUID mediaAssetId,
            UUID coverMediaId,
            @Size(max = ShortVideoEntity.CAPTION_MAX) String caption,
            @Min(1) @Max(ShortVideoEntity.MAX_DURATION_MS) int durationMs,
            Audience audience,
            @Size(max = 10) String language
    ) {
    }

    /** @param positionMs where playback currently is, so the video resumes on another device */
    public record WatchRequest(
            @Size(max = ShortVideoService.MAX_BATCH_EVENTS) List<WatchEventRequest> events,
            @Min(0) Integer positionMs
    ) {
    }

    public record WatchEventRequest(
            @NotNull WatchEventType type,
            @Min(0) Integer watchedMs,
            Float completionRatio,
            Short replayIndex,
            Boolean autoplay,
            Boolean metered
    ) {
    }

    /** @param accepted events stored. Fewer than sent means duplicates were dropped, not that anything failed */
    public record WatchReceipt(int accepted) {
    }
}
