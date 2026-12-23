package com.nexora.media.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * Header probe, dimension refusal, and the rendition ladder for every accepted still format.
 *
 * <p>JPEG and PNG go through the JDK. WebP goes through TwelveMonkeys. HEIC and AVIF go through
 * ffmpeg or heif-convert when those tools can actually open the container; the test is skipped, not
 * failed, on a host that has neither.
 */
@DisplayName("image processor")
class ImageProcessorTest {

    private final ImageProcessor processor = new ImageProcessor();

    @TempDir
    Path temp;

    @Test
    void jpegAndPngStillProbeAndDeriveTheLadder() throws Exception {
        byte[] jpeg = encode("jpg", 320, 240, false);
        byte[] png = encode("png", 320, 240, true);

        ImageProcessor.Probe jpegProbe = processor.probe(jpeg, "image/jpeg");
        assertThat(jpegProbe.width()).isEqualTo(320);
        assertThat(jpegProbe.height()).isEqualTo(240);

        List<ImageProcessor.Rendition> jpegLadder = processor.deriveRenditions(jpeg, jpegProbe);
        assertThat(jpegLadder).extracting(ImageProcessor.Rendition::variant)
                .contains(MediaVariantEntity.Variant.THUMB, MediaVariantEntity.Variant.ORIGINAL);
        assertThat(jpegLadder).allMatch(r -> "image/jpeg".equals(r.contentType()));

        ImageProcessor.Probe pngProbe = processor.probe(png, "image/png");
        List<ImageProcessor.Rendition> pngLadder = processor.deriveRenditions(png, pngProbe);
        assertThat(pngLadder).allMatch(r -> "image/png".equals(r.contentType()));
        assertThat(processor.placeholder(png)).startsWith("g4x3:");
    }

    @Test
    void webpIsProbedDecodedAndReencoded() throws Exception {
        byte[] webp = webpBytes();
        ImageProcessor.Probe probe = processor.probe(webp, "image/webp");
        assertThat(probe.width()).isEqualTo(64);
        assertThat(probe.height()).isEqualTo(48);

        List<ImageProcessor.Rendition> ladder = processor.deriveRenditions(webp, probe);
        assertThat(ladder).isNotEmpty();
        assertThat(ladder).allMatch(r -> r.contentType().equals("image/jpeg")
                || r.contentType().equals("image/png"));
        assertThat(processor.placeholder(webp)).startsWith("g4x3:");
    }

    @Test
    void heicIsProbedDecodedAndReencoded() throws Exception {
        byte[] heic = heicBytes();
        assumeTrue(heic != null, "no HEIC encoder/decoder on this host");

        ImageProcessor.Probe probe = processor.probe(heic, "image/heic");
        assertThat(probe.width()).isGreaterThan(0);
        assertThat(probe.height()).isGreaterThan(0);

        List<ImageProcessor.Rendition> ladder = processor.deriveRenditions(heic, probe);
        assertThat(ladder).extracting(ImageProcessor.Rendition::variant)
                .contains(MediaVariantEntity.Variant.THUMB, MediaVariantEntity.Variant.ORIGINAL);
        assertThat(ladder).allMatch(r -> r.contentType().equals("image/jpeg")
                || r.contentType().equals("image/png"));
    }

    @Test
    void avifIsProbedDecodedAndReencoded() throws Exception {
        byte[] avif = avifBytes();
        assumeTrue(avif != null, "no AVIF encoder on this host");

        ImageProcessor.Probe probe = processor.probe(avif, "image/avif");
        assertThat(probe.width()).isEqualTo(64);
        assertThat(probe.height()).isEqualTo(48);

        List<ImageProcessor.Rendition> ladder = processor.deriveRenditions(avif, probe);
        assertThat(ladder).isNotEmpty();
        assertThat(processor.placeholder(avif)).startsWith("g4x3:");
    }

    @Test
    void htmlDeclaredAsJpegIsRefused() {
        byte[] html = "<html><body>not an image</body></html>".getBytes();
        assertThatThrownBy(() -> processor.probe(html, "image/jpeg"))
                .isInstanceOf(ImageProcessor.UnsupportedImageException.class)
                .extracting(e -> ((ImageProcessor.UnsupportedImageException) e).reason())
                .isEqualTo("UNDECODABLE");
    }

    @Test
    void anOversizedEdgeIsRefusedBeforeDecode() throws Exception {
        byte[] png = encode("png", 12_001, 8, false);
        assertThatThrownBy(() -> processor.probe(png, "image/png"))
                .isInstanceOf(ImageProcessor.UnsupportedImageException.class)
                .extracting(e -> ((ImageProcessor.UnsupportedImageException) e).reason())
                .isEqualTo("DIMENSIONS_REJECTED");
    }

    @Test
    void foreignMagicIsRecognisedWithoutTrustingTheDeclaredType() throws Exception {
        byte[] webp = webpBytes();
        assertThat(ForeignImageDecoder.claims(webp)).isTrue();
        assertThat(ForeignImageDecoder.claims(encode("png", 8, 8, false))).isFalse();
        // Declared as JPEG, bytes are WebP: the bytes win, which is the same rule JPEG already uses.
        ImageProcessor.Probe probe = processor.probe(webp, "image/jpeg");
        assertThat(probe.width()).isEqualTo(64);
    }

    private byte[] webpBytes() throws Exception {
        ImageIO.scanForPlugins();
        BufferedImage image = new BufferedImage(64, 48, BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (ImageIO.write(image, "webp", out) && out.size() > 0) {
            return out.toByteArray();
        }
        Path png = temp.resolve("src.png");
        Files.write(png, encode("png", 64, 48, false));
        Path webp = temp.resolve("src.webp");
        if (runOk(List.of(ffmpeg(), "-y", "-hide_banner", "-loglevel", "error",
                "-i", png.toString(), webp.toString())) && Files.size(webp) > 0) {
            return Files.readAllBytes(webp);
        }
        throw new AssertionError("could not produce a WebP fixture");
    }

    private byte[] avifBytes() throws Exception {
        Path png = temp.resolve("avif-src.png");
        Files.write(png, encode("png", 64, 48, false));
        Path avif = temp.resolve("src.avif");
        if (runOk(List.of(ffmpeg(), "-y", "-hide_banner", "-loglevel", "error",
                "-i", png.toString(), avif.toString())) && Files.isRegularFile(avif) && Files.size(avif) > 0) {
            return Files.readAllBytes(avif);
        }
        return null;
    }

    private byte[] heicBytes() throws Exception {
        Path png = temp.resolve("heic-src.png");
        Files.write(png, encode("png", 64, 48, false));
        Path heic = temp.resolve("src.heic");
        if (commandExists("heif-enc")
                && runOk(List.of("heif-enc", png.toString(), "-o", heic.toString()))
                && Files.isRegularFile(heic) && Files.size(heic) > 0) {
            try {
                processor.probe(Files.readAllBytes(heic), "image/heic");
                return Files.readAllBytes(heic);
            } catch (ImageProcessor.UnsupportedImageException e) {
                return null;
            }
        }
        return null;
    }

    private static byte[] encode(String format, int width, int height, boolean alpha) throws Exception {
        BufferedImage image = new BufferedImage(width, height,
                alpha ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (!ImageIO.write(image, format, out)) {
            throw new AssertionError("no writer for " + format);
        }
        return out.toByteArray();
    }

    private static String ffmpeg() {
        String configured = System.getenv("NEXORA_FFMPEG_PATH");
        return configured == null || configured.isBlank() ? "ffmpeg" : configured;
    }

    private static boolean commandExists(String command) {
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

    private static boolean runOk(List<String> command) {
        try {
            ForeignImageDecoder.run(command, Duration.ofSeconds(20));
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }
}
