package com.nexora.media.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Verifies that a voice note or document is what its declared content type says, and measures a voice note.
 *
 * <h2>The declared type is a claim, and this is where it is checked</h2>
 * A ticket is issued for a declared type, and that type decides the asset's kind and therefore what a message
 * containing it is. So before an audio or document asset is promoted, its bytes must match the declaration:
 * magic bytes for every type, and additionally — when {@code ffprobe} is installed — a probe that the file
 * genuinely contains an audio stream. A mismatch is a terminal rejection, never a silent re-typing: a file
 * declared {@code application/pdf} that is really HTML is refused, not served as HTML.
 *
 * <h2>Duration</h2>
 * From {@code ffprobe} when it is available, otherwise null. A browser-recorded {@code audio/webm} voice note often
 * carries no duration in its container at all; that is reported as null rather than guessed.
 */
@Component
public class FileAssetVerifier {

    private static final Logger log = LoggerFactory.getLogger(FileAssetVerifier.class);
    private static final ObjectMapper JSON = new ObjectMapper();

    /** How much of a text document is inspected for markup. The rest is checked only for valid UTF-8. */
    private static final int TEXT_MARKUP_SCAN = 4096;

    /** A policy refusal of this file. Terminal. */
    public static final class RejectedFileException extends RuntimeException {
        private final String reason;

        public RejectedFileException(String reason, String detail) {
            super(detail);
            this.reason = reason;
        }

        public String reason() {
            return reason;
        }
    }

    private final String ffprobePath;
    private final boolean ffprobeAvailable;

    public FileAssetVerifier(VideoProperties video) {
        this.ffprobePath = video.ffprobePath();
        this.ffprobeAvailable = !"disabled".equals(video.transcoder()) && detect(video.ffprobePath());
        log.info("Voice-note duration probing {}", ffprobeAvailable ? "enabled (ffprobe)" : "unavailable; durations "
                + "will be null and audio is verified by magic bytes only");
    }

    public boolean ffprobeAvailable() {
        return ffprobeAvailable;
    }

    /**
     * Checks a document's bytes against its declared type.
     *
     * @throws RejectedFileException {@code CONTENT_MISMATCH} when they disagree
     */
    public void verifyDocument(byte[] bytes, String contentType) {
        boolean matches = switch (contentType == null ? "" : contentType) {
            case "application/pdf" -> startsWith(bytes, "%PDF-".getBytes(StandardCharsets.US_ASCII));
            case "text/plain", "text/csv" -> isPlainText(bytes);
            default -> false;
        };
        if (!matches) {
            throw new RejectedFileException("CONTENT_MISMATCH", "document bytes do not match " + contentType);
        }
    }

    /**
     * Checks a voice note's bytes against its declared type and returns its duration.
     *
     * @return milliseconds, or null when it cannot be measured
     * @throws RejectedFileException {@code CONTENT_MISMATCH}, {@code NO_AUDIO_STREAM} or {@code AUDIO_TOO_LONG}
     */
    public Integer verifyAudio(byte[] bytes, String contentType, int maxSeconds) {
        if (!audioMagicMatches(bytes, contentType)) {
            throw new RejectedFileException("CONTENT_MISMATCH", "audio bytes do not match " + contentType);
        }
        if (!ffprobeAvailable) {
            return null;
        }
        Integer durationMs = probeAudio(bytes, contentType);
        if (durationMs != null && durationMs > maxSeconds * 1000L) {
            throw new RejectedFileException("AUDIO_TOO_LONG", "longer than " + maxSeconds + "s");
        }
        return durationMs;
    }

    // ------------------------------------------------------------------ sniffing

    static boolean audioMagicMatches(byte[] bytes, String contentType) {
        if (bytes == null || bytes.length < 4) {
            return false;
        }
        return switch (contentType == null ? "" : contentType) {
            // An ID3v2 tag, or an MPEG frame sync (eleven set bits).
            case "audio/mpeg" -> startsWith(bytes, new byte[] {'I', 'D', '3'})
                    || ((bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xE0) == 0xE0);
            // ISO base media: a box whose type is "ftyp" at offset 4.
            case "audio/mp4" -> bytes.length >= 8
                    && bytes[4] == 'f' && bytes[5] == 't' && bytes[6] == 'y' && bytes[7] == 'p';
            // ADTS sync word, an ADIF header, or an ID3 tag in front of either.
            case "audio/aac" -> ((bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xF6) == 0xF0)
                    || startsWith(bytes, new byte[] {'A', 'D', 'I', 'F'})
                    || startsWith(bytes, new byte[] {'I', 'D', '3'});
            case "audio/ogg" -> startsWith(bytes, new byte[] {'O', 'g', 'g', 'S'});
            // EBML header.
            case "audio/webm" -> startsWith(bytes, new byte[] {0x1A, 0x45, (byte) 0xDF, (byte) 0xA3});
            default -> false;
        };
    }

    /**
     * Valid UTF-8, no NUL or other C0 control besides tab, newline and carriage return, and no markup opening in
     * its first few kilobytes. The last check is defence in depth: the media bucket is a different origin from the
     * app, but a text file that is really an HTML page has no business being delivered as one anywhere.
     */
    static boolean isPlainText(byte[] bytes) {
        if (bytes == null) {
            return false;
        }
        String text;
        try {
            text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
        } catch (CharacterCodingException e) {
            return false;
        }
        for (int index = 0; index < text.length(); index++) {
            char ch = text.charAt(index);
            if (ch < 0x20 && ch != '\t' && ch != '\n' && ch != '\r') {
                return false;
            }
        }
        String head = text.substring(0, Math.min(text.length(), TEXT_MARKUP_SCAN)).toLowerCase(Locale.ROOT);
        return !(head.contains("<script") || head.contains("<html") || head.contains("<svg")
                || head.contains("<iframe") || head.contains("<!doctype"));
    }

    private static boolean startsWith(byte[] bytes, byte[] prefix) {
        if (bytes == null || bytes.length < prefix.length) {
            return false;
        }
        for (int index = 0; index < prefix.length; index++) {
            if (bytes[index] != prefix[index]) {
                return false;
            }
        }
        return true;
    }

    // ------------------------------------------------------------------ ffprobe

    private Integer probeAudio(byte[] bytes, String contentType) {
        Path file = null;
        try {
            file = Files.createTempFile("nexora-audio-", ".bin");
            Files.write(file, bytes);
            List<String> command = new ArrayList<>(List.of(ffprobePath, "-v", "error",
                    "-protocol_whitelist", "file", "-f", demuxer(contentType),
                    "-print_format", "json", "-show_streams", "-show_format", file.toString()));
            String output;
            try {
                output = VideoTranscoder.run(command, Duration.ofSeconds(30));
            } catch (RuntimeException e) {
                throw new RejectedFileException("UNREADABLE_AUDIO", "ffprobe could not read the file");
            }
            JsonNode root = JSON.readTree(output);
            JsonNode audio = null;
            for (JsonNode stream : root.path("streams")) {
                if ("audio".equals(stream.path("codec_type").asText())) {
                    audio = stream;
                    break;
                }
            }
            if (audio == null) {
                throw new RejectedFileException("NO_AUDIO_STREAM", "the file has no audio track");
            }
            double seconds = root.path("format").path("duration").asDouble(audio.path("duration").asDouble(0));
            return seconds > 0 ? (int) Math.round(seconds * 1000) : null;
        } catch (IOException e) {
            throw new IllegalStateException("Could not stage audio for probing: " + e.getMessage(), e);
        } finally {
            if (file != null) {
                try {
                    Files.deleteIfExists(file);
                } catch (IOException ignored) {
                    // Temp file; the OS cleans it up.
                }
            }
        }
    }

    static String demuxer(String contentType) {
        return switch (contentType == null ? "" : contentType) {
            case "audio/mpeg" -> "mp3";
            case "audio/mp4" -> "mov";
            case "audio/aac" -> "aac";
            case "audio/ogg" -> "ogg";
            case "audio/webm" -> "matroska";
            default -> throw new RejectedFileException("UNSUPPORTED_AUDIO", "no demuxer for " + contentType);
        };
    }

    private static boolean detect(String ffprobe) {
        try {
            VideoTranscoder.run(List.of(ffprobe, "-version"), Duration.ofSeconds(10));
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }
}
