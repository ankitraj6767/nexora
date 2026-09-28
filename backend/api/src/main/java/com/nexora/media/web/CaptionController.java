package com.nexora.media.web;

import com.nexora.media.domain.CaptionService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * Caption tracks on the caller's own video.
 *
 * <pre>
 * POST /media/tickets {contentType: "text/vtt", byteSize}   → upload the .vtt like any asset, then /complete
 * POST /media/{videoId}/captions {captionAssetId, language, label}
 * GET  /media/{videoId}/captions
 * DELETE /media/{videoId}/captions/{language}
 * </pre>
 *
 * <p>Permissions reuse the media set, because {@code Permission} lives in {@code platform}: attaching a track is
 * describing one's own media for accessibility, the same act as alt text ({@code media:alt-text:write:own});
 * listing is {@code media:asset:read}; removing a track deletes its caption asset, so it is
 * {@code media:asset:delete:own}, audited like any asset delete. Ownership of both assets is checked in
 * {@link CaptionService}. The list is bounded by {@code nexora.media.captions.max-per-video}, so it does not page.
 */
@RestController
@RequestMapping("/api/v1/media/{assetId}/captions")
public class CaptionController {

    private final CaptionService captions;

    public CaptionController(CaptionService captions) {
        this.captions = captions;
    }

    @PostMapping
    @RequiresPermission(Permission.MEDIA_ALT_TEXT_WRITE_OWN)
    @ResponseStatus(HttpStatus.CREATED)
    public CaptionService.CaptionView attach(@PathVariable UUID assetId,
                                             @Valid @RequestBody AttachCaptionRequest request) {
        return captions.attach(CurrentPrincipal.require(), assetId, request.captionAssetId(), request.language(),
                request.label());
    }

    @GetMapping
    @RequiresPermission(Permission.MEDIA_ASSET_READ)
    public List<CaptionService.CaptionView> list(@PathVariable UUID assetId) {
        return captions.list(CurrentPrincipal.require(), assetId);
    }

    @DeleteMapping("/{language}")
    @RequiresPermission(value = Permission.MEDIA_ASSET_DELETE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID assetId, @PathVariable String language) {
        captions.delete(CurrentPrincipal.require(), assetId, language);
    }

    /**
     * @param captionAssetId a {@code READY} caption asset of the caller's ({@code text/vtt} upload)
     * @param language       BCP-47, e.g. {@code en}, {@code pt-BR}; canonicalised
     * @param label          shown in a player's caption menu, 1–80 characters, no quotes
     */
    public record AttachCaptionRequest(@NotNull UUID captionAssetId,
                                       @NotNull @Size(max = 35) String language,
                                       @NotNull @Size(max = 200) String label) {
        /** Never prints the label: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "AttachCaptionRequest[captionAssetId=%s, language=%s]".formatted(captionAssetId, language);
        }
    }
}
