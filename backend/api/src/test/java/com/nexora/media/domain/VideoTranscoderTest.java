package com.nexora.media.domain;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * The ladder arithmetic always, and the real ffmpeg round trip when ffmpeg is installed (it is in CI's media image
 * and on developer machines; the test is skipped, not failed, where it is not).
 */
@DisplayName("video transcoder")
class VideoTranscoderTest {

    private static final String FFMPEG = System.getenv().getOrDefault("NEXORA_FFMPEG_PATH",
            Files.isExecutable(Path.of("/opt/homebrew/bin/ffmpeg")) ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg");
    private static final String FFPROBE = FFMPEG.replace("ffmpeg", "ffprobe");

    private static VideoTranscoder transcoder;

    @BeforeAll
    static void create() {
        transcoder = new VideoTranscoder(new VideoProperties("auto", FFMPEG, FFPROBE, 1, 2,
                Duration.ofMinutes(2), Duration.ofMinutes(5), 2));
    }

    @Test
    void theLadderNeverUpscalesAndKeepsAtLeastOneRung() {
        assertThat(VideoTranscoder.ladderFor(new VideoTranscoder.Probe(1920, 1080, 1000, true, "h264")))
                .extracting(VideoTranscoder.Rung::height).containsExactly(360, 480, 720, 1080);
        assertThat(VideoTranscoder.ladderFor(new VideoTranscoder.Probe(1280, 720, 1000, true, "h264")))
                .extracting(VideoTranscoder.Rung::height).containsExactly(360, 480, 720);
        // Portrait: the short side is the width.
        assertThat(VideoTranscoder.ladderFor(new VideoTranscoder.Probe(720, 1280, 1000, true, "h264")))
                .extracting(VideoTranscoder.Rung::height).containsExactly(360, 480, 720);
        assertThat(VideoTranscoder.ladderFor(new VideoTranscoder.Probe(320, 240, 1000, true, "h264")))
                .extracting(VideoTranscoder.Rung::height).containsExactly(360);
        int[] size = VideoTranscoder.dimensionsFor(new VideoTranscoder.Probe(320, 240, 1, true, "h264"),
                VideoTranscoder.LADDER.getFirst());
        assertThat(size).containsExactly(320, 240);
        int[] portrait = VideoTranscoder.dimensionsFor(new VideoTranscoder.Probe(1080, 1920, 1, true, "h264"),
                new VideoTranscoder.Rung(480, 1400));
        assertThat(portrait).containsExactly(480, 852);
    }

    @Test
    void theDemuxerComesFromTheDeclaredTypeNotTheBytes() {
        assertThat(VideoTranscoder.demuxer("video/mp4")).isEqualTo("mov");
        assertThat(VideoTranscoder.demuxer("video/quicktime")).isEqualTo("mov");
        assertThat(VideoTranscoder.demuxer("video/webm")).isEqualTo("matroska");
        assertThatThrownBy(() -> VideoTranscoder.demuxer("application/x-mpegurl"))
                .isInstanceOf(VideoTranscoder.UnsupportedVideoException.class);
    }

    @Test
    void aRealClipBecomesAPlayableLadderAndAPoster(@TempDir Path dir) throws Exception {
        assumeTrue(transcoder.available(), "ffmpeg with libx264/aac is not installed");
        Path clip = dir.resolve("clip.mp4");
        Process make = new ProcessBuilder(FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "testsrc=size=854x480:rate=24:duration=3",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
                "-metadata", "location=+12.9716+077.5946/", "-shortest",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip.toString())
                .redirectErrorStream(true).start();
        assertThat(make.waitFor(60, TimeUnit.SECONDS)).isTrue();
        assertThat(make.exitValue()).isZero();

        VideoTranscoder.Probe probe = transcoder.probe(clip, "video/mp4");
        assertThat(probe.width()).isEqualTo(854);
        assertThat(probe.height()).isEqualTo(480);
        assertThat(probe.durationMs()).isBetween(2900, 3200);
        assertThat(probe.hasAudio()).isTrue();

        List<VideoTranscoder.EncodedRung> rungs = transcoder.encodeLadder(clip, "video/mp4", probe,
                dir.resolve("out"));
        assertThat(rungs).extracting(r -> r.rung().height()).containsExactly(360, 480);
        VideoTranscoder.EncodedRung top = rungs.getLast();
        assertThat(top.width()).isEqualTo(854);
        String playlist = Files.readString(top.playlist());
        assertThat(playlist).contains("#EXT-X-PLAYLIST-TYPE:VOD").contains("#EXT-X-ENDLIST").contains("seg_0000.ts");
        // Only our own segment names, relative, so the playlist rewriter recognises every line.
        assertThat(playlist.lines().filter(line -> !line.startsWith("#") && !line.isBlank()))
                .allMatch(line -> line.matches("seg_\\d{4}\\.ts"));
        // Container metadata the uploader wrote does not survive the re-encode.
        byte[] segment = Files.readAllBytes(top.directory().resolve("seg_0000.ts"));
        assertThat(new String(segment, java.nio.charset.StandardCharsets.ISO_8859_1)).doesNotContain("+077.5946");

        Path poster = transcoder.poster(clip, "video/mp4", probe, dir);
        byte[] jpeg = Files.readAllBytes(poster);
        assertThat(jpeg[0]).isEqualTo((byte) 0xFF);
        assertThat(jpeg[1]).isEqualTo((byte) 0xD8);
    }

    @Test
    void somethingThatIsNotAVideoIsRejectedNotRetried(@TempDir Path dir) throws Exception {
        assumeTrue(transcoder.available(), "ffmpeg with libx264/aac is not installed");
        Path fake = dir.resolve("fake.mp4");
        // An HLS playlist pretending to be an mp4: with a sniffing demuxer this is how ffmpeg gets told to fetch
        // arbitrary URLs. With the demuxer forced from the declared type it is simply unreadable.
        Files.writeString(fake, "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:10,\nhttp://169.254.169.254/latest\n");
        assertThatThrownBy(() -> transcoder.probe(fake, "video/mp4"))
                .isInstanceOf(VideoTranscoder.UnsupportedVideoException.class)
                .extracting(e -> ((VideoTranscoder.UnsupportedVideoException) e).reason())
                .isEqualTo("UNREADABLE_VIDEO");
    }
}
