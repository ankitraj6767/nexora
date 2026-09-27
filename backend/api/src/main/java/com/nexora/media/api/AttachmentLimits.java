package com.nexora.media.api;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;
import java.util.Locale;

/**
 * Limits for the attachment kinds that only messages carry — voice notes and documents — and for how many
 * attachments one message may carry: {@code nexora.limits.attachments.*}.
 *
 * <p>Bound under {@code nexora.limits} beside the image and video limits so every media ceiling is configured in
 * one place, as its own record so the platform-wide {@code NexoraProperties.Limits} — constructed positionally in
 * tests and read by every module — does not grow fields only {@code media} and {@code messaging} use. Surfaced to
 * clients by {@code GET /api/v1/meta/config} as {@code attachments}.
 *
 * <h2>Why the document list is short</h2>
 * A document is served to other people from our storage. PDF and plain text render inside a viewer that runs no
 * script of ours; Office formats are macro and zip-bomb carriers, HTML and SVG are script containers, and archives
 * are opaque to review. Everything on the list is also sniffed from its bytes before it is promoted, so a file
 * declared {@code application/pdf} that is not a PDF is rejected rather than served under that type.
 *
 * @param allowedAudioTypes    voice notes. Each is verified by magic bytes and, when {@code ffprobe} is
 *                             installed, by probing for an audio stream (which also yields the duration)
 * @param allowedDocumentTypes documents; see above
 * @param maxAudioBytes        per voice note
 * @param maxDocumentBytes     per document
 * @param maxAudioSeconds      longest voice note, enforced only when {@code ffprobe} can measure it
 * @param maxPerMessage        most photos/videos/GIFs one message may carry. Audio and documents travel alone
 */
@ConfigurationProperties(prefix = "nexora.limits.attachments")
public record AttachmentLimits(
        List<String> allowedAudioTypes,
        List<String> allowedDocumentTypes,
        long maxAudioBytes,
        long maxDocumentBytes,
        int maxAudioSeconds,
        int maxPerMessage
) {

    public AttachmentLimits {
        allowedAudioTypes = normalise(allowedAudioTypes == null
                ? List.of("audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/webm")
                : allowedAudioTypes);
        allowedDocumentTypes = normalise(allowedDocumentTypes == null
                ? List.of("application/pdf", "text/plain")
                : allowedDocumentTypes);
        maxAudioBytes = maxAudioBytes <= 0 ? 25L * 1024 * 1024 : maxAudioBytes;
        maxDocumentBytes = maxDocumentBytes <= 0 ? 25L * 1024 * 1024 : maxDocumentBytes;
        maxAudioSeconds = maxAudioSeconds <= 0 ? 900 : maxAudioSeconds;
        maxPerMessage = maxPerMessage <= 0 ? 10 : Math.min(maxPerMessage, 10);
    }

    private static List<String> normalise(List<String> types) {
        return types.stream()
                .filter(type -> type != null && !type.isBlank())
                .map(type -> type.strip().toLowerCase(Locale.ROOT))
                .distinct()
                .toList();
    }
}
