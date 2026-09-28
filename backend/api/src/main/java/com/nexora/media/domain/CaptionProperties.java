package com.nexora.media.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Video captions: {@code nexora.media.captions.*}.
 *
 * @param enabled          whether {@code text/vtt} tickets are issued at all. Off: the type is refused like any other
 *                         unsupported type, and captions already attached keep rendering.
 *                         {@code NEXORA_MEDIA_CAPTIONS_ENABLED}
 * @param maxBytes         ceiling for one caption file, checked at the ticket and again against storage. 512 KB by
 *                         default and never above 2 MB. {@code NEXORA_MEDIA_CAPTION_MAX_BYTES}
 * @param maxCues          most cues one file may hold; more is refused, not truncated
 * @param maxCueChars      most characters of text in one cue, after tags are stripped
 * @param maxPerVideo      most caption languages on one video
 * @param hlsMpegtsOffset  the {@code MPEGTS} value of the {@code X-TIMESTAMP-MAP} header written into served tracks, in
 *                         90 kHz ticks: where the transcoder's first TS timestamp sits. ffmpeg's mpegts muxer starts at
 *                         1.4 s (126000) by default; if cues drift by a constant offset in an HLS player, this is the
 *                         knob. Ignored by players reading the track on its own
 */
@ConfigurationProperties(prefix = "nexora.media.captions")
public record CaptionProperties(boolean enabled, long maxBytes, int maxCues, int maxCueChars, int maxPerVideo,
                                long hlsMpegtsOffset) {

    public static final String CONTENT_TYPE = "text/vtt";

    public CaptionProperties {
        maxBytes = maxBytes <= 0 ? 512L * 1024 : Math.min(maxBytes, 2L * 1024 * 1024);
        maxCues = maxCues <= 0 ? 5_000 : Math.min(maxCues, 50_000);
        maxCueChars = maxCueChars <= 0 ? 500 : Math.min(maxCueChars, 5_000);
        maxPerVideo = maxPerVideo <= 0 ? 30 : Math.min(maxPerVideo, 100);
        hlsMpegtsOffset = hlsMpegtsOffset < 0 ? 126_000 : hlsMpegtsOffset;
    }

    public static CaptionProperties defaults() {
        return new CaptionProperties(true, 0, 0, 0, 0, 126_000);
    }
}
