package com.nexora.media.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Video processing.
 *
 * @param transcoder     {@code auto} (use ffmpeg when it is installed and has H.264/AAC), {@code ffmpeg} (require it;
 *                       boot fails without it) or {@code disabled}. With no transcoder, video uploads answer
 *                       {@code 501} rather than accepting bytes that can never be played
 * @param ffmpegPath     the ffmpeg binary
 * @param ffprobePath    the ffprobe binary
 * @param concurrency    videos transcoded at once. Each uses every core ffmpeg is given, so keep this small
 * @param threads        ffmpeg {@code -threads} per job; 0 lets ffmpeg decide
 * @param jobTimeout     a transcode running longer than this is killed and counted as a failed attempt
 * @param lease          how long a PROCESSING video is left alone before it is presumed abandoned
 * @param segmentSeconds HLS segment length
 */
@ConfigurationProperties(prefix = "nexora.media.video")
public record VideoProperties(String transcoder, String ffmpegPath, String ffprobePath, int concurrency,
                              int threads, Duration jobTimeout, Duration lease, int segmentSeconds) {

    public VideoProperties {
        transcoder = transcoder == null || transcoder.isBlank() ? "auto" : transcoder.strip().toLowerCase();
        ffmpegPath = ffmpegPath == null || ffmpegPath.isBlank() ? "ffmpeg" : ffmpegPath.strip();
        ffprobePath = ffprobePath == null || ffprobePath.isBlank() ? "ffprobe" : ffprobePath.strip();
        concurrency = concurrency <= 0 ? 1 : Math.min(concurrency, 8);
        threads = Math.max(0, threads);
        jobTimeout = jobTimeout == null ? Duration.ofMinutes(30) : jobTimeout;
        lease = lease == null ? Duration.ofMinutes(45) : lease;
        segmentSeconds = segmentSeconds <= 0 ? 4 : Math.min(segmentSeconds, 10);
        if (lease.compareTo(jobTimeout) <= 0) {
            // A lease shorter than the timeout would let a second worker claim a job that is still running.
            lease = jobTimeout.plusMinutes(5);
        }
    }
}
