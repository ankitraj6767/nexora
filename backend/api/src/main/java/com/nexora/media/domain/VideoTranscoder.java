package com.nexora.media.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

/**
 * FFmpeg, as a narrowly-used external process: probe a video, cut an HLS ladder, grab a poster.
 *
 * <h2>Hostile input</h2>
 * The bytes are a stranger's, and ffmpeg is a large C parser. Three things keep the blast radius small:
 * <ul>
 *   <li><b>The demuxer is forced from the declared type</b> ({@code -f mov} / {@code -f matroska}). Without it
 *       ffmpeg sniffs the content, and a file that sniffs as an HLS playlist or a concat list can make ffmpeg open
 *       other files or URLs — the classic SSRF / local-file-read in media pipelines.</li>
 *   <li><b>{@code -protocol_whitelist file}</b>, so even a demuxer that follows references cannot reach the network.
 *       The mov demuxer's external data references ({@code enable_drefs}) stay at their default, off.</li>
 *   <li><b>A hard timeout</b> per process, and arguments passed as an argv list, never through a shell.</li>
 * </ul>
 * In production this should additionally run in a sandboxed task with no credentials (see DEPLOYMENT.md).
 *
 * <h2>Output</h2>
 * Every rung is re-encoded — H.264 Main, AAC stereo when present, metadata and chapters dropped — so nothing the uploader put in
 * the container (location tags, a second hidden stream) survives into what viewers download.
 */
@Component
@EnableConfigurationProperties(VideoProperties.class)
public class VideoTranscoder {

    private static final Logger log = LoggerFactory.getLogger(VideoTranscoder.class);
    private static final ObjectMapper JSON = new ObjectMapper();

    /** Rung heights (short side) and their peak video bitrates in kbit/s. */
    static final List<Rung> LADDER = List.of(
            new Rung(360, 800), new Rung(480, 1400), new Rung(720, 2800), new Rung(1080, 5000));
    static final int AUDIO_KBPS = 96;
    /** Displayed pixels on the longer side, beyond which a source is refused rather than decoded. */
    static final int MAX_EDGE = 4096;

    public record Rung(int height, int videoKbps) {
    }

    /** What ffprobe says, already corrected for rotation (display dimensions). */
    public record Probe(int width, int height, int durationMs, boolean hasAudio, String codec) {
    }

    /** One encoded rung: its playlist and segments on disk. */
    public record EncodedRung(Rung rung, int width, int height, Path directory, Path playlist, long bytes, String codecs) {
    }

    /** A policy refusal of this particular file (terminal), as opposed to a failure of ours (retryable). */
    public static final class UnsupportedVideoException extends RuntimeException {
        private final String reason;

        public UnsupportedVideoException(String reason, String detail) {
            super(detail);
            this.reason = reason;
        }

        public String reason() {
            return reason;
        }
    }

    private final VideoProperties properties;
    private final boolean available;

    public VideoTranscoder(VideoProperties properties) {
        this.properties = properties;
        this.available = !"disabled".equals(properties.transcoder()) && detect();
        if (!available && "ffmpeg".equals(properties.transcoder())) {
            throw new IllegalStateException("nexora.media.video.transcoder=ffmpeg but " + properties.ffmpegPath()
                    + " / " + properties.ffprobePath() + " are not usable (need libx264 and aac)");
        }
        if (available) {
            log.info("Video transcoding enabled ({}, concurrency {})", properties.ffmpegPath(),
                    properties.concurrency());
        } else {
            log.warn("Video transcoding is unavailable (transcoder={}); video uploads will answer 501",
                    properties.transcoder());
        }
    }

    /** Whether videos can be accepted at all. */
    public boolean available() {
        return available;
    }

    private boolean detect() {
        try {
            String encoders = run(List.of(properties.ffmpegPath(), "-hide_banner", "-encoders"),
                    Duration.ofSeconds(10));
            run(List.of(properties.ffprobePath(), "-version"), Duration.ofSeconds(10));
            return encoders.contains("libx264") && encoders.matches("(?s).*\\baac\\b.*");
        } catch (RuntimeException e) {
            log.debug("ffmpeg detection failed: {}", e.getMessage());
            return false;
        }
    }

    // ------------------------------------------------------------------ probe

    public Probe probe(Path input, String contentType) {
        List<String> command = new ArrayList<>(List.of(properties.ffprobePath(), "-v", "error",
                "-protocol_whitelist", "file", "-f", demuxer(contentType),
                "-print_format", "json", "-show_streams", "-show_format", input.toString()));
        String output;
        try {
            output = run(command, Duration.ofMinutes(1));
        } catch (RuntimeException e) {
            throw new UnsupportedVideoException("UNREADABLE_VIDEO", "ffprobe could not read the file");
        }
        JsonNode root;
        try {
            root = JSON.readTree(output);
        } catch (IOException e) {
            throw new UnsupportedVideoException("UNREADABLE_VIDEO", "ffprobe output was not JSON");
        }
        JsonNode video = null;
        boolean hasAudio = false;
        for (JsonNode stream : root.path("streams")) {
            String type = stream.path("codec_type").asText();
            if ("video".equals(type) && video == null
                    && stream.path("disposition").path("attached_pic").asInt(0) == 0) {
                video = stream;
            } else if ("audio".equals(type)) {
                hasAudio = true;
            }
        }
        if (video == null) {
            throw new UnsupportedVideoException("NO_VIDEO_STREAM", "the file has no video track");
        }
        int width = video.path("width").asInt(0);
        int height = video.path("height").asInt(0);
        if (width <= 0 || height <= 0) {
            throw new UnsupportedVideoException("UNREADABLE_VIDEO", "no frame dimensions");
        }
        int rotation = Math.abs(rotation(video)) % 180;
        if (rotation == 90) {
            int swap = width;
            width = height;
            height = swap;
        }
        if (Math.max(width, height) > MAX_EDGE) {
            throw new UnsupportedVideoException("VIDEO_TOO_LARGE", "frames larger than " + MAX_EDGE + "px");
        }
        double seconds = root.path("format").path("duration").asDouble(
                video.path("duration").asDouble(0));
        if (!(seconds > 0)) {
            throw new UnsupportedVideoException("UNREADABLE_VIDEO", "no duration");
        }
        return new Probe(width, height, (int) Math.round(seconds * 1000), hasAudio,
                video.path("codec_name").asText("unknown"));
    }

    private static int rotation(JsonNode video) {
        JsonNode tags = video.path("tags").path("rotate");
        if (tags.isTextual() || tags.isNumber()) {
            return tags.asInt(0);
        }
        for (JsonNode side : video.path("side_data_list")) {
            if (side.has("rotation")) {
                return side.path("rotation").asInt(0);
            }
        }
        return 0;
    }

    // ------------------------------------------------------------------ encode

    /** The rungs worth encoding for this source: none above its short side, and always at least the lowest. */
    static List<Rung> ladderFor(Probe probe) {
        int shortSide = Math.min(probe.width(), probe.height());
        List<Rung> rungs = LADDER.stream().filter(rung -> rung.height() <= shortSide).toList();
        return rungs.isEmpty() ? List.of(LADDER.getFirst()) : rungs;
    }

    /** Output dimensions for a rung, even-numbered as H.264 requires, never larger than the source. */
    static int[] dimensionsFor(Probe probe, Rung rung) {
        int shortTarget = Math.min(rung.height(), Math.min(probe.width(), probe.height()));
        boolean landscape = probe.width() >= probe.height();
        double scale = (double) shortTarget / Math.min(probe.width(), probe.height());
        int w = even(landscape ? probe.width() * scale : shortTarget);
        int h = even(landscape ? shortTarget : probe.height() * scale);
        return new int[] {w, h};
    }

    private static int even(double value) {
        int rounded = (int) Math.round(value);
        return Math.max(2, rounded - (rounded % 2));
    }

    public List<EncodedRung> encodeLadder(Path input, String contentType, Probe probe, Path workDir) {
        List<EncodedRung> encoded = new ArrayList<>();
        for (Rung rung : ladderFor(probe)) {
            int[] size = dimensionsFor(probe, rung);
            Path directory = workDir.resolve("hls_" + rung.height());
            try {
                Files.createDirectories(directory);
            } catch (IOException e) {
                throw new IllegalStateException("Cannot create " + directory, e);
            }
            Path playlist = directory.resolve("index.m3u8");
            List<String> command = new ArrayList<>(List.of(properties.ffmpegPath(), "-nostdin", "-hide_banner",
                    "-loglevel", "error", "-y",
                    "-protocol_whitelist", "file", "-f", demuxer(contentType), "-i", input.toString(),
                    "-map", "0:v:0", "-map", "0:a:0?",
                    "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
                    "-vf", "scale=%d:%d:flags=bicubic,format=yuv420p".formatted(size[0], size[1]),
                    "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-crf", "23",
                    "-maxrate", rung.videoKbps() + "k", "-bufsize", (rung.videoKbps() * 2) + "k",
                    "-force_key_frames", "expr:gte(t,n_forced*" + properties.segmentSeconds() + ")",
                    "-sc_threshold", "0",
                    "-c:a", "aac", "-b:a", AUDIO_KBPS + "k", "-ac", "2", "-ar", "48000",
                    "-f", "hls", "-hls_time", String.valueOf(properties.segmentSeconds()),
                    "-hls_playlist_type", "vod", "-hls_segment_type", "mpegts",
                    "-hls_segment_filename", directory.resolve("seg_%04d.ts").toString()));
            if (properties.threads() > 0) {
                command.addAll(List.of("-threads", String.valueOf(properties.threads())));
            }
            command.add(playlist.toString());
            try {
                run(command, properties.jobTimeout());
            } catch (RuntimeException e) {
                throw new IllegalStateException("ffmpeg failed on the " + rung.height() + "p rung: "
                        + e.getMessage(), e);
            }
            String codecs = inspectEncodedCodecs(directory.resolve("seg_0000.ts"), probe.hasAudio());
            encoded.add(new EncodedRung(rung, size[0], size[1], directory, playlist, directoryBytes(directory), codecs));
        }
        return encoded;
    }

    /** Inspect the generated fixed-layout TS, never the client's input metadata or a remote URI. */
    private String inspectEncodedCodecs(Path firstSegment, boolean expectedAudio) {
        try {
            String output = run(List.of(properties.ffprobePath(), "-v", "error", "-protocol_whitelist", "file",
                    "-f", "mpegts", "-show_streams", "-show_entries",
                    "stream=codec_type,codec_name,profile,extradata", "-show_data", "-print_format", "json",
                    firstSegment.toString()), Duration.ofSeconds(15));
            String codecs = HlsCodecs.fromProbe(JSON.readTree(output), expectedAudio);
            if (codecs != null) return codecs;
        } catch (IOException | RuntimeException e) {
            // The optional manifest attribute must be omitted when we cannot prove the format.
        }
        log.warn("Encoded HLS codec metadata could not be verified; manifest CODECS will be omitted");
        return null;
    }

    /** A JPEG still from early in the video, sized like the largest rung, for display before playback. */
    public Path poster(Path input, String contentType, Probe probe, Path workDir) {
        Path poster = workDir.resolve("poster.jpg");
        double at = Math.min(1.0, probe.durationMs() / 2000.0);
        int[] size = dimensionsFor(probe, ladderFor(probe).getLast());
        run(List.of(properties.ffmpegPath(), "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-protocol_whitelist", "file", "-ss", String.format(Locale.ROOT, "%.3f", at),
                "-f", demuxer(contentType), "-i", input.toString(),
                "-map_metadata", "-1", "-frames:v", "1",
                "-vf", "scale=%d:%d".formatted(size[0], size[1]), "-q:v", "3", poster.toString()),
                Duration.ofMinutes(2));
        return poster;
    }

    static String demuxer(String contentType) {
        return switch (contentType == null ? "" : contentType) {
            case "video/mp4", "video/quicktime" -> "mov";
            case "video/webm" -> "matroska";
            default -> throw new UnsupportedVideoException("UNSUPPORTED_VIDEO", "no demuxer for " + contentType);
        };
    }

    private static long directoryBytes(Path directory) {
        try (Stream<Path> files = Files.list(directory)) {
            return files.mapToLong(path -> {
                try {
                    return Files.size(path);
                } catch (IOException e) {
                    return 0;
                }
            }).sum();
        } catch (IOException e) {
            return 0;
        }
    }

    // ------------------------------------------------------------------ process

    /**
     * Runs a command (argv, no shell) and returns stdout. stderr is merged into a bounded tail kept for the error.
     */
    static String run(List<String> command, Duration timeout) {
        Path stdout = null;
        try {
            stdout = Files.createTempFile("nexora-ff-", ".out");
            Process process = new ProcessBuilder(command)
                    .redirectErrorStream(false)
                    .redirectOutput(stdout.toFile())
                    .redirectError(ProcessBuilder.Redirect.PIPE)
                    .start();
            // stderr is drained on a thread so a chatty ffmpeg cannot fill the pipe and deadlock.
            StringBuilder tail = new StringBuilder();
            Thread drain = Thread.ofVirtual().start(() -> {
                try (var reader = process.errorReader(StandardCharsets.UTF_8)) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        synchronized (tail) {
                            tail.append(line).append('\n');
                            if (tail.length() > 2000) {
                                tail.delete(0, tail.length() - 2000);
                            }
                        }
                    }
                } catch (IOException ignored) {
                    // The process ended.
                }
            });
            if (!process.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS)) {
                process.destroyForcibly();
                throw new IllegalStateException("timed out after " + timeout);
            }
            drain.join(2000);
            if (process.exitValue() != 0) {
                String detail;
                synchronized (tail) {
                    detail = tail.toString().strip();
                }
                throw new IllegalStateException("exit " + process.exitValue()
                        + (detail.isEmpty() ? "" : ": " + detail.substring(Math.max(0, detail.length() - 300))));
            }
            return Files.readString(stdout, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("could not run " + command.getFirst() + ": " + e.getMessage(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted", e);
        } finally {
            if (stdout != null) {
                try {
                    Files.deleteIfExists(stdout);
                } catch (IOException ignored) {
                    // Temp file; the OS cleans it up.
                }
            }
        }
    }
}
