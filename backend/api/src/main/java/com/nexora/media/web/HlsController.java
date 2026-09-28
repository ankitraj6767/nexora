package com.nexora.media.web;

import com.nexora.media.domain.HlsService;
import com.nexora.platform.security.PermitAnonymous;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.net.URI;
import java.util.UUID;

/**
 * Serves signed HLS playlists and segment redirects. See {@link HlsService} for why these exist.
 *
 * <p>Anonymous because a video player cannot attach a bearer token to the requests it makes; the HMAC in the URL
 * is the credential, and it is only ever minted after the content's privacy gate has passed.
 */
@RestController
@RequestMapping("/api/v1/media/{assetId}/hls")
public class HlsController {

    private static final MediaType PLAYLIST = MediaType.parseMediaType(HlsService.PLAYLIST_TYPE);

    private final HlsService hls;

    public HlsController(HlsService hls) {
        this.hls = hls;
    }

    @GetMapping("/master.m3u8")
    @PermitAnonymous(reason = "A video player cannot send a bearer token. The URL carries an HMAC over the asset, "
            + "path and a short expiry, minted only after the content's privacy gate passed.")
    public ResponseEntity<String> master(@PathVariable UUID assetId, @RequestParam long exp,
                                         @RequestParam String sig) {
        return playlist(hls.master(assetId, exp, sig));
    }

    @GetMapping("/{height}.m3u8")
    @PermitAnonymous(reason = "A rung playlist, reached from a signed master. Same HMAC-and-expiry credential.")
    public ResponseEntity<String> rung(@PathVariable UUID assetId, @PathVariable int height,
                                       @RequestParam long exp, @RequestParam String sig) {
        return playlist(hls.rung(assetId, height, exp, sig));
    }

    @GetMapping("/{height}/{segment:seg_\\d{4}\\.ts}")
    @PermitAnonymous(reason = "A segment, reached from a signed rung playlist. Redirects to a freshly presigned "
            + "object URL; the bytes never pass through the API.")
    public ResponseEntity<Void> segment(@PathVariable UUID assetId, @PathVariable int height,
                                        @PathVariable String segment, @RequestParam long exp,
                                        @RequestParam String sig) {
        return ResponseEntity.status(HttpStatus.FOUND)
                .location(URI.create(hls.segmentRedirect(assetId, height, segment, exp, sig)))
                .cacheControl(CacheControl.noStore())
                .build();
    }

    @GetMapping("/captions/{language}.m3u8")
    @PermitAnonymous(reason = "A subtitle playlist, reached from a signed master. Same HMAC-and-expiry credential, "
            + "bound to the language in the path.")
    public ResponseEntity<String> captionPlaylist(@PathVariable UUID assetId, @PathVariable String language,
                                                  @RequestParam long exp, @RequestParam String sig) {
        return playlist(hls.captionPlaylist(assetId, language, exp, sig));
    }

    @GetMapping("/captions/{language}.vtt")
    @PermitAnonymous(reason = "A caption track for a <track> element or an HLS player, neither of which can send a "
            + "bearer token. The URL is minted with the rendition URLs after the content's privacy gate passed.")
    public ResponseEntity<String> captionTrack(@PathVariable UUID assetId, @PathVariable String language,
                                               @RequestParam long exp, @RequestParam String sig) {
        return ResponseEntity.ok()
                .contentType(CAPTIONS)
                .cacheControl(CacheControl.noStore())
                .header("X-Content-Type-Options", "nosniff")
                // Plain text by construction (WebVttParser); the policy makes sure nothing sniffs it into more.
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .body(hls.captionTrack(assetId, language, exp, sig));
    }

    private static final MediaType CAPTIONS = MediaType.parseMediaType("text/vtt;charset=UTF-8");

    private static ResponseEntity<String> playlist(String body) {
        return ResponseEntity.ok()
                .contentType(PLAYLIST)
                // Private and short: the body carries signed links for this viewer.
                .cacheControl(CacheControl.noStore())
                .header("X-Content-Type-Options", "nosniff")
                .body(body);
    }
}
