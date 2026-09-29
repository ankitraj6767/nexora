package com.nexora.media.web;

import com.nexora.media.domain.MediaLibraryService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The caller's own media library.
 *
 * <p>A separate controller from {@link MediaController} only to keep the list read apart from the upload lifecycle;
 * the prefix is the same, and {@code /mine} is a literal segment, so it never collides with {@code /{assetId}}.
 */
@RestController
@RequestMapping("/api/v1/media")
public class MediaLibraryController {

    private final MediaLibraryService library;

    public MediaLibraryController(MediaLibraryService library) {
        this.library = library;
    }

    /**
     * The caller's uploads, newest first, cursor-paged ({@code limit} 1..48, default 24). Each row is the
     * {@code MediaView} plus what the asset is attached to. Owner-only: the account is the session's. Alt text is
     * edited with {@code PATCH /media/{id}/alt-text} and an asset removed with {@code DELETE /media/{id}}.
     */
    @GetMapping("/mine")
    @RequiresPermission(Permission.MEDIA_ASSET_READ)
    public Page<MediaLibraryService.LibraryItem> mine(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return library.mine(CurrentPrincipal.require(), cursor, limit);
    }
}
