package com.nexora.media.web;

import com.nexora.media.api.MediaView;
import com.nexora.media.domain.GifService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * The GIF picker: provider search proxied through the server, and import as a real asset.
 *
 * <p>All three are the upload permission, because they are how somebody chooses media to attach — the same act as
 * requesting an upload ticket, just with a provider instead of a camera roll. {@code 501} on every endpoint when no
 * provider is configured ({@code capabilities.gifSearch = false} on {@code /meta/config}); see {@link GifService}.
 */
@RestController
@RequestMapping("/api/v1/media/gifs")
public class GifController {

    private final GifService gifs;

    public GifController(GifService gifs) {
        this.gifs = gifs;
    }

    /** Search, strict safe-search, cursor-paged. Rate limited per account ({@code gif.search}). */
    @GetMapping("/search")
    @RequiresPermission(Permission.MEDIA_UPLOAD_TICKET_CREATE)
    public GifService.Page search(@RequestParam(name = "q") String query,
                                  @RequestParam(name = "cursor", required = false) String cursor,
                                  @RequestParam(name = "limit", defaultValue = "24") int limit) {
        return gifs.search(CurrentPrincipal.require(), query, cursor, limit);
    }

    /** The provider's trending GIFs, strict safe-search, cursor-paged. Same limit as search. */
    @GetMapping("/trending")
    @RequiresPermission(Permission.MEDIA_UPLOAD_TICKET_CREATE)
    public GifService.Page trending(@RequestParam(name = "cursor", required = false) String cursor,
                                    @RequestParam(name = "limit", defaultValue = "24") int limit) {
        return gifs.trending(CurrentPrincipal.require(), cursor, limit);
    }

    /**
     * Fetches the chosen GIF server-side from the provider's CDN and stores it as the caller's asset. The response is
     * an ordinary {@link MediaView} in {@code UPLOADED}/{@code PROCESSING}; the client polls {@code GET /media/{id}}
     * exactly as it does after completing an upload, and attaches the id to a post or message the same way.
     */
    @PostMapping("/import")
    @RequiresPermission(Permission.MEDIA_UPLOAD_TICKET_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public MediaView importGif(@Valid @RequestBody ImportRequest request) {
        return gifs.importGif(CurrentPrincipal.require(), request.providerId());
    }

    /** @param providerId the {@code id} from a search or trending result — never a URL */
    public record ImportRequest(@NotBlank @Size(max = 64) String providerId) {
    }
}
