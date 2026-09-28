package com.nexora.media.api;

import java.util.List;
import java.util.UUID;

/**
 * A media asset as a client should render it.
 *
 * <p>Contains no storage keys and no bucket names. Clients receive short-lived signed URLs per rendition, so
 * a leaked response body stops being useful within minutes and re-issuing a URL runs the privacy gate again
 * — which is what makes a block or an unfriend take effect on media rather than only on the post around it.
 *
 * @param status      {@code PENDING} | {@code UPLOADED} | {@code PROCESSING} | {@code READY} |
 *                    {@code FAILED} | {@code REJECTED}. Surfaced rather than hidden: a client showing a
 *                    determinate "processing" state is honest, and a spinner that never resolves is not
 * @param altText     author-supplied description. Null is <b>not</b> substituted with a generated string;
 *                    a wrong description is worse for a screen-reader user than an acknowledged missing one
 * @param blurhash    20-byte gradient placeholder, so a slow connection shows shapes rather than grey boxes
 * @param renditions  available sizes, largest last. Empty until the asset is {@code READY}
 * @param failureCode stable code when {@code status} is {@code FAILED} or {@code REJECTED}; null otherwise.
 *                    Distinguishing the two matters to the user: one is retryable and ours, the other is a
 *                    policy decision and theirs
 * @param captions    caption tracks of a {@code READY} video, by language; empty for every other asset. Each URL is a
 *                    signed link like the HLS playlists, minted under the same gate as the renditions. The HLS master
 *                    playlist carries the same tracks as its {@code SUBTITLES} group
 */
public record MediaView(
        UUID id,
        String kind,
        String status,
        String contentType,
        Integer width,
        Integer height,
        Integer durationMs,
        String altText,
        String blurhash,
        List<Rendition> renditions,
        String failureCode,
        List<Caption> captions
) {

    public MediaView {
        captions = captions == null ? List.of() : List.copyOf(captions);
    }

    /** The shape before captions: none. */
    public MediaView(UUID id, String kind, String status, String contentType, Integer width, Integer height,
                     Integer durationMs, String altText, String blurhash, List<Rendition> renditions,
                     String failureCode) {
        this(id, kind, status, contentType, width, height, durationMs, altText, blurhash, renditions, failureCode,
                List.of());
    }

    /**
     * One caption track.
     *
     * @param language  canonical BCP-47 tag ({@code en}, {@code pt-BR})
     * @param label     the author's name for the track, shown in a player's caption menu
     * @param url       signed {@code text/vtt} URL; plain text cues only
     * @param expiresAt when {@code url} stops working
     */
    public record Caption(String language, String label, String url, java.time.Instant expiresAt) {
    }

    /**
     * One downloadable size.
     *
     * @param variant   {@code THUMB} | {@code SMALL} | {@code MEDIUM} | {@code LARGE} | {@code ORIGINAL} for
     *                  images; {@code POSTER}, {@code HLS_360}…{@code HLS_1080} (one rung each) and {@code HLS}
     *                  (the adaptive master playlist — what a player should be given) for video
     * @param url       short-lived signed URL
     * @param expiresAt when {@code url} stops working. Clients must re-fetch the view rather than caching
     *                  the URL past this, and the field exists so they can do that without guessing
     */
    public record Rendition(
            String variant,
            String url,
            java.time.Instant expiresAt,
            Integer width,
            Integer height,
            Long byteSize,
            /** {@code image/jpeg}, {@code application/vnd.apple.mpegurl}, … so a client can pick a player. */
            String contentType,
            /** Peak video bitrate for an HLS rung; null otherwise. */
            Integer bitrateKbps
    ) {
    }
}
