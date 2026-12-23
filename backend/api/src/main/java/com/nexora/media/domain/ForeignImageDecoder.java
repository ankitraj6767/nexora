package com.nexora.media.domain;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import javax.imageio.ImageIO;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/**
 * Decodes WebP, HEIC/HEIF and AVIF into a PNG that {@link ImageProcessor} can treat like any other still.
 *
 * <p>A stock JDK reads JPEG, PNG and GIF only. WebP is handled in-process by the TwelveMonkeys ImageIO
 * plugin when it is on the classpath. HEIC and AVIF are not: they are decoded by the same ffmpeg already
 * bundled in the API and workers images, with {@code heif-convert} as a fallback when ffmpeg cannot open
 * an HEIF container (typical of distro ffmpeg builds that ship without libheif).
 *
 * <h2>Hostile input</h2>
 * The bytes are a stranger's. ffmpeg is invoked with a forced demuxer, {@code -protocol_whitelist file},
 * an argv list rather than a shell, and a hard timeout — the same controls {@link VideoTranscoder} uses,
 * for the same SSRF / local-file-read reason.
 *
 * <p>Dimensions are read with ffprobe (or from the converted PNG's header) before the rest of the
 * pipeline allocates for pixels. A 64000×64000 HEIC is refused at that point.
 */
final class ForeignImageDecoder {

    private static final Logger log = LoggerFactory.getLogger(ForeignImageDecoder.class);

    private static final Duration PROBE_TIMEOUT = Duration.ofSeconds(15);
    private static final Duration DECODE_TIMEOUT = Duration.ofSeconds(30);

    private final String ffmpegPath;
    private final String ffprobePath;
    private final String heifConvertPath;

    ForeignImageDecoder() {
        this(envOr("NEXORA_FFMPEG_PATH", "ffmpeg"),
                envOr("NEXORA_FFPROBE_PATH", "ffprobe"),
                envOr("NEXORA_HEIF_CONVERT_PATH", "heif-convert"));
    }

    ForeignImageDecoder(String ffmpegPath, String ffprobePath, String heifConvertPath) {
        this.ffmpegPath = ffmpegPath;
        this.ffprobePath = ffprobePath;
        this.heifConvertPath = heifConvertPath;
    }

    /**
     * Whether these bytes are a format this decoder is responsible for.
     *
     * <p>Magic, not the declared content type: a file called {@code photo.heic} that is really HTML is
     * not claimed here, and a HEIC uploaded as {@code image/jpeg} still is.
     */
    static boolean claims(byte[] bytes) {
        return formatOf(bytes) != null;
    }

    /**
     * Header dimensions without producing a full raster for the rest of the pipeline.
     *
     * @throws ImageProcessor.UnsupportedImageException when the container cannot be read or the
     *         dimensions are missing
     */
    ImageProcessor.Probe probe(byte[] bytes) {
        Format format = formatOf(bytes);
        if (format == null) {
            throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                    "Not a WebP, HEIC or AVIF image");
        }
        Path work = null;
        try {
            work = Files.createTempDirectory("nexora-img-");
            Path input = work.resolve("in." + format.extension);
            Files.write(input, bytes);
            ProbeSize size = probeWithFfprobe(input, format);
            if (size == null) {
                // No usable ffprobe: convert first, then read the PNG header. The conversion is the
                // decode, so this path is weaker against a bomb than ffprobe; production images ship
                // ffprobe next to ffmpeg, which is why that is the primary path.
                byte[] png = convert(input, format, work);
                return probePng(png, format);
            }
            return new ImageProcessor.Probe(size.width, size.height, format.imageIoName, 1);
        } catch (ImageProcessor.UnsupportedImageException e) {
            throw e;
        } catch (IOException e) {
            throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                    "Could not read the image header");
        } finally {
            deleteRecursively(work);
        }
    }

    /** Rasterise to PNG. Called only after {@link #probe} has accepted the dimensions. */
    byte[] toPng(byte[] bytes) {
        Format format = formatOf(bytes);
        if (format == null) {
            throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                    "Not a WebP, HEIC or AVIF image");
        }
        Path work = null;
        try {
            work = Files.createTempDirectory("nexora-img-");
            Path input = work.resolve("in." + format.extension);
            Files.write(input, bytes);
            return convert(input, format, work);
        } catch (ImageProcessor.UnsupportedImageException e) {
            throw e;
        } catch (IOException e) {
            throw new ImageProcessor.UnsupportedImageException("UNDECODABLE", "Decode failed");
        } finally {
            deleteRecursively(work);
        }
    }

    private ProbeSize probeWithFfprobe(Path input, Format format) {
        if (!commandExists(ffprobePath)) {
            return null;
        }
        try {
            String output = run(List.of(ffprobePath, "-v", "error",
                    "-protocol_whitelist", "file",
                    "-f", format.demuxer,
                    "-select_streams", "v:0",
                    "-show_entries", "stream=width,height",
                    "-of", "csv=p=0",
                    input.toString()), PROBE_TIMEOUT);
            String[] parts = output.strip().split(",");
            if (parts.length < 2) {
                return null;
            }
            int width = Integer.parseInt(parts[0].trim());
            int height = Integer.parseInt(parts[1].trim());
            if (width <= 0 || height <= 0) {
                return null;
            }
            return new ProbeSize(width, height);
        } catch (RuntimeException e) {
            log.debug("ffprobe could not read {}: {}", format, e.toString());
            return null;
        }
    }

    private byte[] convert(Path input, Format format, Path work) throws IOException {
        Path output = work.resolve("out.png");
        RuntimeException ffmpegFailure = null;
        if (commandExists(ffmpegPath)) {
            try {
                run(List.of(ffmpegPath, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                        "-protocol_whitelist", "file",
                        "-f", format.demuxer,
                        "-i", input.toString(),
                        "-frames:v", "1",
                        "-map_metadata", "-1",
                        output.toString()), DECODE_TIMEOUT);
                if (Files.isRegularFile(output) && Files.size(output) > 0) {
                    return Files.readAllBytes(output);
                }
            } catch (RuntimeException e) {
                ffmpegFailure = e;
                log.debug("ffmpeg could not decode {}: {}", format, e.toString());
            }
        }
        if (format.heifContainer && commandExists(heifConvertPath)) {
            try {
                run(List.of(heifConvertPath, input.toString(), output.toString()), DECODE_TIMEOUT);
                Path produced = Files.isRegularFile(output) ? output : firstPng(work);
                if (produced != null && Files.size(produced) > 0) {
                    return Files.readAllBytes(produced);
                }
            } catch (RuntimeException | IOException e) {
                log.debug("heif-convert could not decode {}: {}", format, e.toString());
            }
        }
        if (ffmpegFailure != null) {
            throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                    "Could not decode " + format.imageIoName);
        }
        throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                "No decoder for " + format.imageIoName);
    }

    private static ImageProcessor.Probe probePng(byte[] png, Format format) {
        try (var input = ImageIO.createImageInputStream(new java.io.ByteArrayInputStream(png))) {
            var readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) {
                throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                        "Decoder produced no image");
            }
            var reader = readers.next();
            try {
                reader.setInput(input, true, true);
                return new ImageProcessor.Probe(reader.getWidth(0), reader.getHeight(0),
                        format.imageIoName, 1);
            } finally {
                reader.dispose();
            }
        } catch (IOException e) {
            throw new ImageProcessor.UnsupportedImageException("UNDECODABLE",
                    "Could not read the converted image header");
        }
    }

    static Format formatOf(byte[] bytes) {
        if (bytes == null || bytes.length < 12) {
            return null;
        }
        if (bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') {
            return Format.WEBP;
        }
        if (bytes[4] == 'f' && bytes[5] == 't' && bytes[6] == 'y' && bytes[7] == 'p') {
            String brand = new String(bytes, 8, 4, StandardCharsets.US_ASCII)
                    .toLowerCase(Locale.ROOT);
            if (brand.equals("avif") || brand.equals("avis") || brand.equals("avio")) {
                return Format.AVIF;
            }
            if (brand.equals("heic") || brand.equals("heix") || brand.equals("hevc")
                    || brand.equals("hevx") || brand.equals("heim") || brand.equals("heis")
                    || brand.equals("mif1") || brand.equals("msf1") || brand.equals("miaf")) {
                // mif1/msf1 are generic HEIF brands; AVIF files also list mif1 as a compatible
                // brand, but their major brand is avif/avis, which is checked first.
                return Format.HEIC;
            }
        }
        return null;
    }

    private static Path firstPng(Path directory) throws IOException {
        try (var files = Files.list(directory)) {
            return files.filter(path -> path.getFileName().toString().endsWith(".png")
                            && !path.getFileName().toString().equals("out.png"))
                    .findFirst()
                    .orElse(null);
        }
    }

    private static boolean commandExists(String command) {
        if (command == null || command.isBlank()) {
            return false;
        }
        Path asPath = Path.of(command);
        if (asPath.isAbsolute() || command.indexOf('/') >= 0) {
            return Files.isExecutable(asPath);
        }
        String path = System.getenv("PATH");
        if (path == null) {
            return false;
        }
        for (String dir : path.split(":")) {
            if (Files.isExecutable(Path.of(dir, command))) {
                return true;
            }
        }
        return false;
    }

    static String run(List<String> command, Duration timeout) {
        Path stdout = null;
        try {
            stdout = Files.createTempFile("nexora-img-", ".out");
            Process process = new ProcessBuilder(command)
                    .redirectErrorStream(false)
                    .redirectOutput(stdout.toFile())
                    .redirectError(ProcessBuilder.Redirect.PIPE)
                    .start();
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

    private static void deleteRecursively(Path root) {
        if (root == null) {
            return;
        }
        try (var walk = Files.walk(root)) {
            walk.sorted((a, b) -> b.compareTo(a)).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // Best-effort cleanup of a temp directory.
                }
            });
        } catch (IOException ignored) {
            // Best-effort cleanup of a temp directory.
        }
    }

    private static String envOr(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? fallback : value.strip();
    }

    enum Format {
        WEBP("webp", "webp_pipe", "webp", false),
        HEIC("heic", "mov", "heic", true),
        AVIF("avif", "mov", "avif", true);

        final String extension;
        final String demuxer;
        final String imageIoName;
        final boolean heifContainer;

        Format(String extension, String demuxer, String imageIoName, boolean heifContainer) {
            this.extension = extension;
            this.demuxer = demuxer;
            this.imageIoName = imageIoName;
            this.heifContainer = heifContainer;
        }
    }

    private record ProbeSize(int width, int height) {
    }
}
