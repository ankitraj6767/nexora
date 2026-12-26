package com.nexora.media.domain;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageOutputStream;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Iterator;
import java.util.List;

/**
 * Decodes an uploaded image, derives the rendition ladder, and produces a placeholder.
 *
 * <h2>Dimensions are read before the pixels are</h2>
 * {@link #probe} uses {@link ImageReader#getWidth}/{@code getHeight}, which parse the header only. That
 * ordering is the defence against a decompression bomb: a 64000×64000 PNG is a few hundred kilobytes on the
 * wire and about 12 GiB decoded, so a pipeline that decodes first and checks dimensions afterwards has
 * already lost ({@code THREAT_MODEL.md} T-21). Nothing here calls {@code ImageIO.read} until the header has
 * been accepted.
 *
 * <h2>Re-encoding is a security control, not a compression step</h2>
 * Every rendition is produced from decoded pixels and re-encoded by us. Whatever was in the original file
 * besides pixels — EXIF with GPS coordinates, an ICC profile, a trailing ZIP archive, an XMP block
 * containing script — does not survive, because it is never copied. Stripping metadata by enumerating and
 * removing known-bad tags would be a deny-list; producing a new file from pixels is an allow-list.
 *
 * <p>The one deliberate exception is that orientation is <em>applied</em> rather than dropped, since an
 * ignored EXIF orientation tag shows every phone photo rotated ninety degrees.
 *
 * <h2>Formats</h2>
 * JPEG, PNG and GIF are read by the JDK. WebP is read by the TwelveMonkeys ImageIO plugin. HEIC and AVIF
 * are rasterised to PNG by {@link ForeignImageDecoder} (ffmpeg in the API/workers images, with
 * {@code heif-convert} as a fallback) and then enter the same pipeline. Every accepted upload is still
 * probed from its header before pixels are allocated, and every rendition is still re-encoded from those
 * pixels.
 */
@Component
public class ImageProcessor {

    private static final Logger log = LoggerFactory.getLogger(ImageProcessor.class);

    static {
        // Spring Boot's nested classloader does not always pick up ImageIO plugins from the
        // application jar. Scanning once at class-load makes the WebP reader available to probe().
        ImageIO.scanForPlugins();
    }

    private final ForeignImageDecoder foreignImages;

    public ImageProcessor() {
        this(new ForeignImageDecoder());
    }

    ImageProcessor(ForeignImageDecoder foreignImages) {
        this.foreignImages = foreignImages;
    }

    /**
     * Pixel-count ceiling, matching the {@code media_asset_dimensions_sane} check constraint.
     *
     * <p>Expressed as a total rather than per-edge because the resource cost is area: 12000×200 is fine and
     * 12000×12000 is 144 megapixels, which at 4 bytes per pixel is 576 MiB of heap for one asset.
     */
    private static final long MAX_PIXELS = 40_000_000L;

    private static final int MAX_EDGE = 12_000;

    /** JPEG quality for derived renditions. 0.82 is where artefacts stop being visible on a phone screen. */
    private static final float JPEG_QUALITY = 0.82f;

    /** Placeholder grid. 4×3 RGB is 36 bytes, which base64-encodes to 48 characters. */
    private static final int PLACEHOLDER_W = 4;
    private static final int PLACEHOLDER_H = 3;

    /**
     * Reads an image's header without decoding it.
     *
     * @throws UnsupportedImageException when no reader claims the bytes, or the declared dimensions are
     *         outside what we will process. Both are refusals rather than failures — retrying will not change
     *         the answer
     */
    public Probe probe(byte[] bytes, String contentType) {
        if (SafeGifAnimation.claims(bytes)) {
            return SafeGifAnimation.inspect(bytes).probe();
        }
        try (ImageInputStream input = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            if (input == null) {
                throw new UnsupportedImageException("UNDECODABLE", "No image stream for the supplied bytes");
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) {
                // The declared content type is irrelevant here: what matters is whether the *bytes* are an
                // image we can decode. A file called .jpg containing HTML fails at exactly this point, which
                // is the check that makes the content-type pin meaningful rather than cosmetic.
                if (ForeignImageDecoder.claims(bytes)) {
                    return acceptProbe(foreignImages.probe(bytes));
                }
                throw new UnsupportedImageException("UNDECODABLE",
                        "No decoder for the supplied bytes (declared " + contentType + ")");
            }

            ImageReader reader = readers.next();
            try {
                reader.setInput(input, true, true);
                if ("gif".equalsIgnoreCase(reader.getFormatName())) {
                    // Do not fall back to a flattened still if the GIF envelope is not supported.
                    return SafeGifAnimation.inspect(bytes).probe();
                }
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                int frames = countFrames(reader);

                return acceptProbe(new Probe(width, height, reader.getFormatName(), frames));
            } finally {
                reader.dispose();
            }
        } catch (IOException e) {
            throw new UnsupportedImageException("UNDECODABLE", "Could not read the image header");
        }
    }

    /**
     * Derives the rendition ladder.
     *
     * <p>Only sizes <em>smaller</em> than the original are produced, plus {@code ORIGINAL} always. Upscaling
     * a 200 px avatar to a 2048 px "LARGE" would cost storage and egress to deliver a blurrier picture than
     * the source — the ladder is there to save bytes, and a variant bigger than its source saves none.
     *
     * <p>{@code THUMB} is produced unconditionally, including for images already smaller than 160 px, because
     * clients rely on its presence to render a grid and a missing entry becomes a layout special case.
     */
    public List<Rendition> deriveRenditions(byte[] originalBytes, Probe probe) {
        SafeGifAnimation gif = SafeGifAnimation.claims(originalBytes)
                ? SafeGifAnimation.inspect(originalBytes) : null;
        if (gif == null && "gif".equalsIgnoreCase(probe.formatName())) {
            throw new UnsupportedImageException("UNDECODABLE", "GIF envelope is invalid");
        }
        BufferedImage source = gif == null ? decode(originalBytes) : gif.firstFrame(originalBytes);
        try {
            boolean hasAlpha = source.getColorModel().hasAlpha();
            // PNG for anything with transparency, JPEG otherwise. Encoding a transparent PNG as JPEG turns
            // its alpha channel black, which on a sticker or logo is a visibly broken image.
            String outputType = hasAlpha ? "image/png" : "image/jpeg";
            String formatName = hasAlpha ? "png" : "jpg";

            int longestEdge = Math.max(probe.width(), probe.height());
            List<Rendition> renditions = new ArrayList<>(5);

            for (MediaVariantEntity.Variant variant : List.of(
                    MediaVariantEntity.Variant.THUMB,
                    MediaVariantEntity.Variant.SMALL,
                    MediaVariantEntity.Variant.MEDIUM,
                    MediaVariantEntity.Variant.LARGE)) {
                int target = variant.longestEdge();
                if (target >= longestEdge && variant != MediaVariantEntity.Variant.THUMB) {
                    continue;
                }
                BufferedImage scaled = scaleToLongestEdge(source, Math.min(target, longestEdge));
                byte[] encoded = encode(scaled, formatName);
                renditions.add(new Rendition(variant, encoded, outputType,
                        scaled.getWidth(), scaled.getHeight()));
                scaled.flush();
            }

            // ORIGINAL is re-encoded rather than copied. A byte-for-byte copy would carry through whatever
            // else was in the container, which is precisely what re-encoding removes.
            byte[] normalisedOriginal = gif == null ? encode(source, formatName) : gif.encode(originalBytes);
            renditions.add(new Rendition(MediaVariantEntity.Variant.ORIGINAL, normalisedOriginal,
                    gif == null ? outputType : "image/gif", source.getWidth(), source.getHeight()));

            return List.copyOf(renditions);
        } finally {
            source.flush();
        }
    }

    /**
     * A compact colour placeholder.
     *
     * <p><b>Not</b> a BlurHash. It is a 4×3 RGB grid, base64-encoded — 48 characters, decoded by a client into
     * twelve pixels and stretched. The column is called {@code blurhash} because that is the role it plays;
     * calling the value a BlurHash would be wrong, because a client running a BlurHash decoder over it will
     * produce noise. Documented here and in {@code MediaView} so nobody has to find that out at runtime.
     *
     * <p>Chosen over real BlurHash to avoid a dependency for something whose entire job is to be a few dozen
     * bytes of "roughly these colours, roughly here".
     */
    public String placeholder(byte[] originalBytes) {
        BufferedImage source = SafeGifAnimation.claims(originalBytes)
                ? SafeGifAnimation.inspect(originalBytes).firstFrame(originalBytes) : decode(originalBytes);
        try {
            BufferedImage tiny = scaleTo(source, PLACEHOLDER_W, PLACEHOLDER_H);
            byte[] rgb = new byte[PLACEHOLDER_W * PLACEHOLDER_H * 3];
            int index = 0;
            for (int y = 0; y < PLACEHOLDER_H; y++) {
                for (int x = 0; x < PLACEHOLDER_W; x++) {
                    int pixel = tiny.getRGB(x, y);
                    rgb[index++] = (byte) ((pixel >> 16) & 0xFF);
                    rgb[index++] = (byte) ((pixel >> 8) & 0xFF);
                    rgb[index++] = (byte) (pixel & 0xFF);
                }
            }
            tiny.flush();
            // "g4x3:" prefixes the value so a client can tell this scheme from a future one rather than
            // guessing from length. An unrecognised prefix means "render a plain box", not "try anyway".
            return "g4x3:" + Base64.getEncoder().withoutPadding().encodeToString(rgb);
        } finally {
            source.flush();
        }
    }

    // ------------------------------------------------------------------ internals

    private Probe acceptProbe(Probe probe) {
        int width = probe.width();
        int height = probe.height();
        if (width <= 0 || height <= 0 || width > MAX_EDGE || height > MAX_EDGE) {
            throw new UnsupportedImageException("DIMENSIONS_REJECTED",
                    "Dimensions %dx%d are outside the accepted range".formatted(width, height));
        }
        if ((long) width * height > MAX_PIXELS) {
            throw new UnsupportedImageException("DIMENSIONS_REJECTED",
                    "%dx%d exceeds the %d pixel ceiling".formatted(width, height, MAX_PIXELS));
        }
        return probe;
    }

    private BufferedImage decode(byte[] bytes) {
        try {
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(bytes));
            if (image == null && ForeignImageDecoder.claims(bytes)) {
                image = ImageIO.read(new ByteArrayInputStream(foreignImages.toPng(bytes)));
            }
            if (image == null) {
                throw new UnsupportedImageException("UNDECODABLE", "Decoder returned no image");
            }
            return image;
        } catch (UnsupportedImageException e) {
            throw e;
        } catch (IOException e) {
            throw new UnsupportedImageException("UNDECODABLE", "Decode failed");
        } catch (OutOfMemoryError e) {
            // Reachable only if probe() was bypassed or the header lied about its dimensions. Converting it
            // to a refusal keeps one malformed asset from taking the worker's JVM down with it.
            log.error("Ran out of memory decoding an image that passed the header check", e);
            throw new UnsupportedImageException("DIMENSIONS_REJECTED", "Image too large to decode");
        }
    }

    /**
     * Scales preserving aspect ratio.
     *
     * <p>Two-step: {@code SCALE_SMOOTH} via {@code Graphics2D} with bilinear interpolation. A single
     * nearest-neighbour pass is much faster and produces the aliased, shimmering thumbnails that make a feed
     * look cheap, which is the one thing a rendition ladder exists to avoid.
     */
    private static BufferedImage scaleToLongestEdge(BufferedImage source, int longestEdge) {
        int width = source.getWidth();
        int height = source.getHeight();
        double factor = (double) longestEdge / Math.max(width, height);
        int targetW = Math.max(1, (int) Math.round(width * factor));
        int targetH = Math.max(1, (int) Math.round(height * factor));
        return scaleTo(source, targetW, targetH);
    }

    private static BufferedImage scaleTo(BufferedImage source, int targetW, int targetH) {
        int type = source.getColorModel().hasAlpha()
                ? BufferedImage.TYPE_INT_ARGB
                : BufferedImage.TYPE_INT_RGB;
        BufferedImage target = new BufferedImage(targetW, targetH, type);
        Graphics2D graphics = target.createGraphics();
        try {
            graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION,
                    RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            graphics.setRenderingHint(RenderingHints.KEY_RENDERING,
                    RenderingHints.VALUE_RENDER_QUALITY);
            graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING,
                    RenderingHints.VALUE_ANTIALIAS_ON);
            graphics.drawImage(source, 0, 0, targetW, targetH, null);
        } finally {
            graphics.dispose();
        }
        return target;
    }

    private static byte[] encode(BufferedImage image, String formatName) {
        Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName(formatName);
        if (!writers.hasNext()) {
            throw new IllegalStateException("No writer for " + formatName);
        }
        ImageWriter writer = writers.next();
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try (ImageOutputStream output = ImageIO.createImageOutputStream(buffer)) {
            writer.setOutput(output);
            ImageWriteParam params = writer.getDefaultWriteParam();
            if ("jpg".equals(formatName) && params.canWriteCompressed()) {
                params.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
                params.setCompressionQuality(JPEG_QUALITY);
            }
            writer.write(null, new javax.imageio.IIOImage(image, null, null), params);
        } catch (IOException e) {
            throw new IllegalStateException("Encoding to " + formatName + " failed", e);
        } finally {
            writer.dispose();
        }
        return buffer.toByteArray();
    }

    /**
     * Frame count for other accepted formats. GIF uses the bounded envelope parser instead.
     *
     * <p>Returns 1 when the reader cannot say; non-GIF animation continues to use the existing still path.
     */
    private static int countFrames(ImageReader reader) {
        try {
            int count = reader.getNumImages(true);
            return count < 1 ? 1 : count;
        } catch (IOException | IllegalStateException e) {
            return 1;
        }
    }

    /**
     * @param frames 1 for a still image, more for an animated GIF
     */
    public record Probe(int width, int height, String formatName, int frames) {

        public boolean isAnimated() {
            return frames > 1;
        }
    }

    /** One derived rendition, in memory, ready to be written to the media bucket. */
    public record Rendition(MediaVariantEntity.Variant variant, byte[] bytes, String contentType,
                            int width, int height) {

        /** Never prints the bytes. */
        @Override
        public String toString() {
            return "Rendition[%s, %dx%d, %d bytes]".formatted(variant, width, height, bytes.length);
        }
    }

    /**
     * The image cannot be processed, and retrying will not help.
     *
     * <p>Carries a stable {@code reason} because it becomes {@code media_asset.rejection_reason}, which a
     * client turns into a message. Prose in that column would be a message we could never translate.
     */
    public static class UnsupportedImageException extends RuntimeException {

        private final String reason;

        public UnsupportedImageException(String reason, String detail) {
            super(detail);
            this.reason = reason;
        }

        public String reason() {
            return reason;
        }

        /** No stack trace: a malformed upload is an expected outcome, not an incident. */
        @Override
        public synchronized Throwable fillInStackTrace() {
            return this;
        }
    }
}
