package com.nexora.media.web;

import com.nexora.media.api.MediaView;
import com.nexora.media.domain.MediaService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * Media.
 *
 * <h2>Three calls, and none of them carries bytes</h2>
 * <pre>
 * POST /media/tickets        → { assetId, url, method, headers }
 * PUT  &lt;url&gt;                 → straight to object storage, not to us
 * POST /media/{id}/complete  → we verify what storage actually holds
 * </pre>
 *
 * <p>The upload itself does not appear in this controller because it does not reach this application. That is
 * the whole point of {@code adr/0004}: a 512 MiB PUT occupying a request thread is a denial-of-service
 * primitive with no upside, and the same bytes going client → storage cost us nothing but a signature.
 *
 * <h2>There is no "read any asset" endpoint</h2>
 * {@code GET /media/{id}} returns an asset only to its owner. A viewer reaches somebody else's media through
 * the post, comment or message it is attached to, and that content's own privacy gate is the authorization. A
 * by-id read for arbitrary viewers would be a second path to the same bytes with weaker checks, which is the
 * standard way a privacy model acquires a hole.
 */
@RestController
@RequestMapping("/api/v1/media")
public class MediaController {

    private final MediaService media;

    public MediaController(MediaService media) {
        this.media = media;
    }

    /**
     * Authorises one upload.
     *
     * <p>The client must send the returned headers <b>exactly</b>: they are part of the signature, so storage
     * refuses a PUT that alters one. Returns {@code 501} for video — there is no transcoder, and accepting the
     * upload to leave it processing forever would spend the user's data allowance to hide a missing feature.
     */
    @PostMapping("/tickets")
    @RequiresPermission(Permission.MEDIA_UPLOAD_TICKET_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public MediaService.UploadTicket createTicket(@Valid @RequestBody CreateTicketRequest request) {
        return media.issueTicket(CurrentPrincipal.require(), request.contentType(), request.byteSize());
    }

    /**
     * Confirms the upload finished.
     *
     * <p>Idempotent: a second call returns the current view rather than an error, because clients retry on
     * flaky mobile networks and a duplicate completion is the expected case.
     */
    @PostMapping("/{assetId}/complete")
    @RequiresPermission(Permission.MEDIA_UPLOAD_TICKET_CREATE)
    public MediaView complete(@PathVariable UUID assetId) {
        return media.completeUpload(CurrentPrincipal.require(), assetId);
    }

    /** One of the caller's own assets, with its current processing status. */
    @GetMapping("/{assetId}")
    @RequiresPermission(Permission.MEDIA_ASSET_READ)
    public MediaView read(@PathVariable UUID assetId) {
        return media.readOwn(CurrentPrincipal.require(), assetId);
    }

    /**
     * Sets or clears the alt text.
     *
     * <p>Separate from the composer's post body so a description can be added after publishing — the most
     * common moment somebody realises they forgot one is when a reply points it out.
     */
    @PatchMapping("/{assetId}/alt-text")
    @RequiresPermission(Permission.MEDIA_ALT_TEXT_WRITE_OWN)
    public MediaView setAltText(@PathVariable UUID assetId,
                               @Valid @RequestBody AltTextRequest request) {
        return media.setAltText(CurrentPrincipal.require(), assetId, request.altText());
    }

    @DeleteMapping("/{assetId}")
    @RequiresPermission(value = Permission.MEDIA_ASSET_DELETE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID assetId) {
        media.delete(CurrentPrincipal.require(), assetId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param contentType exact type, compared against the allow-list. {@code image/svg+xml} is not on it:
     *                    SVG is a script container, and one served from a domain holding session cookies is
     *                    stored XSS
     * @param byteSize    exact length. Pinned into the signature, so a ticket for a 2 MiB photo cannot upload
     *                    2 GiB
     */
    public record CreateTicketRequest(
            @NotBlank @Size(max = 100) String contentType,
            @Positive long byteSize
    ) {
    }

    /** @param altText null or blank clears it. No description is generated to fill the gap */
    public record AltTextRequest(@Size(max = 1000) String altText) {
        /** Never prints the text: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "AltTextRequest[length=%d]".formatted(altText == null ? 0 : altText.length());
        }
    }
}
