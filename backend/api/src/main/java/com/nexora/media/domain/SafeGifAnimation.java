package com.nexora.media.domain;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageTypeSpecifier;
import javax.imageio.ImageWriter;
import javax.imageio.metadata.IIOMetadataNode;
import javax.imageio.stream.MemoryCacheImageInputStream;
import javax.imageio.stream.MemoryCacheImageOutputStream;
import java.awt.AlphaComposite;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.awt.image.IndexColorModel;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Bounded GIF-only envelope inspection and frame-by-frame re-encoding. The input's application/comment
 * metadata and raw container are never copied: only decoded pixels, validated frame rectangles, timing,
 * disposal and an optional standard loop count are emitted. The media worker scans before calling decode.
 */
final class SafeGifAnimation {
    private static final int MAX_BYTES = 10 * 1024 * 1024;
    private static final int MAX_FRAMES = 100;
    private static final long MAX_CANVAS_PIXELS = 8_000_000L;
    private static final long MAX_TOTAL_PIXELS = 40_000_000L;
    private static final long MAX_DURATION_CENTISECONDS = 6_000;
    private static final String STREAM_FORMAT = "javax_imageio_gif_stream_1.0";
    private static final String IMAGE_FORMAT = "javax_imageio_gif_image_1.0";

    private final int width;
    private final int height;
    private final byte[] globalPalette;
    private final int backgroundIndex;
    private final Integer loopCount;
    private final List<Frame> frames;

    private record Control(int delay, int disposal, boolean transparent) {
        static final Control DEFAULT = new Control(0, 0, false);
    }
    private record Frame(int x, int y, int width, int height, Control control) { }

    private SafeGifAnimation(int width, int height, byte[] globalPalette, int backgroundIndex,
                             Integer loopCount, List<Frame> frames) {
        this.width = width;
        this.height = height;
        this.globalPalette = globalPalette;
        this.backgroundIndex = backgroundIndex;
        this.loopCount = loopCount;
        this.frames = List.copyOf(frames);
    }

    static boolean claims(byte[] bytes) {
        return bytes.length >= 6 && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F'
                && bytes[3] == '8' && (bytes[4] == '7' || bytes[4] == '9') && bytes[5] == 'a';
    }

    static SafeGifAnimation inspect(byte[] bytes) {
        if (!claims(bytes)) throw invalid("GIF header is invalid");
        if (bytes.length > MAX_BYTES) throw limit("GIF exceeds the bounded container size");
        Cursor c = new Cursor(bytes);
        c.skip(6);
        int width = c.u16(), height = c.u16(), flags = c.u8(), background = c.u8();
        c.u8(); // pixel aspect ratio is not retained
        long canvasPixels = (long) width * height;
        if (width < 1 || height < 1 || width > 12_000 || height > 12_000 || canvasPixels > MAX_CANVAS_PIXELS) {
            throw limit("GIF logical screen exceeds the image budget");
        }
        byte[] global = (flags & 0x80) != 0 ? c.take(3 * (2 << (flags & 7))) : null;
        if (global != null && background >= global.length / 3) throw invalid("GIF background index is invalid");
        List<Frame> frames = new ArrayList<>();
        Integer loop = null;
        Control control = Control.DEFAULT;
        long duration = 0;
        while (true) {
            int tag = c.u8();
            if (tag == 0x3b) {
                if (frames.isEmpty()) throw invalid("GIF has no image frame");
                // Trailing bytes are deliberately not part of the decoded/re-encoded result.
                return new SafeGifAnimation(width, height, global, background, loop, frames);
            }
            if (tag == 0x21) {
                int label = c.u8();
                if (label == 0xf9) {
                    if (c.u8() != 4) throw invalid("GIF graphics control is invalid");
                    int packed = c.u8(), delay = c.u16();
                    c.u8(); // palette transparency is reconstructed from the decoded frame
                    if (c.u8() != 0) throw invalid("GIF graphics control is unterminated");
                    int disposal = (packed >> 2) & 7;
                    if (disposal > 3 || (packed & 2) != 0) {
                        throw invalid("GIF uses unsupported interactive/disposal control");
                    }
                    control = new Control(delay, disposal, (packed & 1) != 0);
                } else if (label == 0xff) {
                    int n = c.u8();
                    if (n == 0) throw invalid("GIF application extension is empty");
                    byte[] identifier = c.take(n);
                    String name = new String(identifier, StandardCharsets.US_ASCII);
                    if (name.equals("NETSCAPE2.0") || name.equals("ANIMEXTS1.0")) {
                        if (c.u8() != 3 || c.u8() != 1) throw invalid("GIF loop extension is invalid");
                        int count = c.u16();
                        if (c.u8() != 0 || (loop != null && loop != count)) {
                            throw invalid("GIF loop extension is contradictory");
                        }
                        loop = count;
                    } else {
                        c.skipBlocks(false);
                    }
                } else if (label == 0x01) {
                    // Plain-text rendering is not a decoded image frame. Refuse rather than discard visible content.
                    throw invalid("GIF plain-text extensions are unsupported");
                } else {
                    c.skipBlocks(false);
                }
                continue;
            }
            if (tag != 0x2c) throw invalid("GIF image descriptor is invalid");
            int x = c.u16(), y = c.u16(), w = c.u16(), h = c.u16(), packed = c.u8();
            if (w < 1 || h < 1 || x + w > width || y + h > height) {
                throw invalid("GIF frame is outside its logical screen");
            }
            if ((packed & 0x80) != 0) {
                c.skip(3 * (2 << (packed & 7)));
            } else if (global == null) {
                throw invalid("GIF frame has no color table");
            }
            int codeSize = c.u8();
            if (codeSize < 2 || codeSize > 8) throw invalid("GIF image data is invalid");
            c.skipBlocks(true);
            frames.add(new Frame(x, y, w, h, control));
            duration += Math.max(2, control.delay());
            if (frames.size() > MAX_FRAMES || canvasPixels * frames.size() > MAX_TOTAL_PIXELS
                    || duration > MAX_DURATION_CENTISECONDS) {
                throw limit("GIF exceeds the frame, pixel or duration budget");
            }
            control = Control.DEFAULT;
        }
    }

    ImageProcessor.Probe probe() {
        return new ImageProcessor.Probe(width, height, "gif", frames.size());
    }

    BufferedImage firstFrame(byte[] bytes) {
        ImageReader reader = ImageIO.getImageReadersByFormatName("gif").next();
        try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes))) {
            reader.setInput(input, false, true);
            BufferedImage frame = readFrame(reader, 0);
            BufferedImage canvas = new BufferedImage(width, height, BufferedImage.TYPE_INT_ARGB);
            Graphics2D graphics = canvas.createGraphics();
            try {
                Frame first = frames.getFirst();
                if (globalPalette != null && !first.control().transparent()) {
                    int i = backgroundIndex * 3;
                    graphics.setColor(new Color(globalPalette[i] & 255, globalPalette[i+1] & 255,
                            globalPalette[i+2] & 255));
                    graphics.fillRect(0, 0, width, height);
                }
                graphics.setComposite(AlphaComposite.SrcOver);
                graphics.drawImage(frame, first.x(), first.y(), null);
            } finally {
                graphics.dispose();
                frame.flush();
            }
            return canvas;
        } catch (IOException | IndexOutOfBoundsException e) {
            throw invalid("GIF first frame cannot be decoded");
        } finally {
            reader.dispose();
        }
    }

    byte[] encode(byte[] bytes) {
        ImageReader reader = ImageIO.getImageReadersByFormatName("gif").next();
        ImageWriter writer = ImageIO.getImageWritersByFormatName("gif").next();
        BoundedOutput buffer = new BoundedOutput();
        try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes));
             var output = new MemoryCacheImageOutputStream(buffer)) {
            reader.setInput(input, false, true);
            writer.setOutput(output);
            var param = writer.getDefaultWriteParam();
            var stream = writer.getDefaultStreamMetadata(param);
            var streamTree = (IIOMetadataNode) stream.getAsTree(STREAM_FORMAT);
            node(streamTree, "Version").setAttribute("value", "89a");
            var descriptor = node(streamTree, "LogicalScreenDescriptor");
            descriptor.setAttribute("logicalScreenWidth", Integer.toString(width));
            descriptor.setAttribute("logicalScreenHeight", Integer.toString(height));
            descriptor.setAttribute("colorResolution", "8");
            descriptor.setAttribute("pixelAspectRatio", "0");
            if (globalPalette != null) {
                var global = node(streamTree, "GlobalColorTable");
                global.setAttribute("sizeOfGlobalColorTable", Integer.toString(globalPalette.length / 3));
                global.setAttribute("backgroundColorIndex", Integer.toString(backgroundIndex));
                global.setAttribute("sortFlag", "FALSE");
                writePalette(global, globalPalette);
            }
            stream.setFromTree(STREAM_FORMAT, streamTree);
            writer.prepareWriteSequence(stream);
            for (int index = 0; index < frames.size(); index++) {
                Frame frame = frames.get(index);
                BufferedImage decoded = readFrame(reader, index);
                try {
                    // Only the decoder's pixels/palette and our allowlisted metadata are passed to the writer.
                    var metadata = writer.getDefaultImageMetadata(ImageTypeSpecifier.createFromRenderedImage(decoded), param);
                    var tree = (IIOMetadataNode) metadata.getAsTree(IMAGE_FORMAT);
                    if (!(decoded.getColorModel() instanceof IndexColorModel model)) {
                        throw invalid("GIF decoder did not return an indexed color frame");
                    }
                    // JDK's default writer metadata can use its default palette even for indexed input.
                    // Explicitly derive the local color table from the decoded pixel palette.
                    int paletteSize = 2;
                    while (paletteSize < model.getMapSize()) paletteSize *= 2;
                    if (paletteSize > 256) throw invalid("GIF decoded palette is invalid");
                    byte[] localPalette = new byte[paletteSize * 3];
                    for (int i = 0; i < model.getMapSize(); i++) {
                        localPalette[3*i] = (byte) model.getRed(i);
                        localPalette[3*i+1] = (byte) model.getGreen(i);
                        localPalette[3*i+2] = (byte) model.getBlue(i);
                    }
                    var local = node(tree, "LocalColorTable");
                    local.setAttribute("sizeOfLocalColorTable", Integer.toString(paletteSize));
                    local.setAttribute("sortFlag", "FALSE");
                    writePalette(local, localPalette);
                    var image = node(tree, "ImageDescriptor");
                    image.setAttribute("imageLeftPosition", Integer.toString(frame.x()));
                    image.setAttribute("imageTopPosition", Integer.toString(frame.y()));
                    image.setAttribute("imageWidth", Integer.toString(frame.width()));
                    image.setAttribute("imageHeight", Integer.toString(frame.height()));
                    image.setAttribute("interlaceFlag", "FALSE");
                    var control = node(tree, "GraphicControlExtension");
                    control.setAttribute("disposalMethod", switch (frame.control().disposal()) {
                        case 1 -> "doNotDispose";
                        case 2 -> "restoreToBackgroundColor";
                        case 3 -> "restoreToPrevious";
                        default -> "none";
                    });
                    control.setAttribute("userInputFlag", "FALSE");
                    control.setAttribute("delayTime", Integer.toString(frame.control().delay()));
                    int transparent = model.getTransparentPixel();
                    if (frame.control().transparent() && transparent < 0) {
                        throw invalid("GIF transparency cannot be preserved");
                    }
                    control.setAttribute("transparentColorFlag", transparent < 0 ? "FALSE" : "TRUE");
                    control.setAttribute("transparentColorIndex", Integer.toString(Math.max(0, transparent)));
                    if (index == 0 && loopCount != null) {
                        var applications = node(tree, "ApplicationExtensions");
                        var application = new IIOMetadataNode("ApplicationExtension");
                        application.setAttribute("applicationID", "NETSCAPE");
                        application.setAttribute("authenticationCode", "2.0");
                        application.setUserObject(new byte[]{1, (byte) (loopCount & 255), (byte) (loopCount >> 8)});
                        applications.appendChild(application);
                    }
                    metadata.setFromTree(IMAGE_FORMAT, tree);
                    writer.writeToSequence(new IIOImage(decoded, null, metadata), param);
                    if (output.getStreamPosition() > MAX_BYTES) throw limit("GIF encoded size exceeds budget");
                    output.flushBefore(output.getStreamPosition());
                } finally {
                    decoded.flush();
                }
            }
            writer.endWriteSequence();
            output.flush();
        } catch (IOException | IndexOutOfBoundsException e) {
            throw invalid("GIF animation cannot be re-encoded");
        } finally {
            reader.dispose();
            writer.dispose();
        }
        byte[] encoded = buffer.toByteArray();
        SafeGifAnimation result = inspect(encoded);
        if (result.frames.size() != frames.size() || result.width != width || result.height != height
                || !java.util.Objects.equals(result.loopCount, loopCount)) {
            throw invalid("GIF re-encoding did not preserve its animation");
        }
        for (int i = 0; i < frames.size(); i++) {
            if (!result.frames.get(i).equals(frames.get(i))) {
                throw invalid("GIF re-encoding did not preserve frame geometry or timing");
            }
        }
        return encoded;
    }

    private BufferedImage readFrame(ImageReader reader, int index) throws IOException {
        Frame frame = frames.get(index);
        if (reader.getWidth(index) != frame.width() || reader.getHeight(index) != frame.height()) {
            throw invalid("GIF decoder frame geometry differs from its bounded envelope");
        }
        BufferedImage image = reader.read(index);
        if (image == null || image.getWidth() != frame.width() || image.getHeight() != frame.height()) {
            if (image != null) image.flush();
            throw invalid("GIF decoder returned an invalid frame");
        }
        return image;
    }

    private static void writePalette(IIOMetadataNode table, byte[] palette) {
        while (table.hasChildNodes()) table.removeChild(table.getFirstChild());
        for (int i = 0; i < palette.length; i += 3) {
            var entry = new IIOMetadataNode("ColorTableEntry");
            entry.setAttribute("index", Integer.toString(i / 3));
            entry.setAttribute("red", Integer.toString(palette[i] & 255));
            entry.setAttribute("green", Integer.toString(palette[i+1] & 255));
            entry.setAttribute("blue", Integer.toString(palette[i+2] & 255));
            table.appendChild(entry);
        }
    }

    private static IIOMetadataNode node(IIOMetadataNode parent, String name) {
        for (int i = 0; i < parent.getLength(); i++) {
            if (name.equals(parent.item(i).getNodeName())) return (IIOMetadataNode) parent.item(i);
        }
        var result = new IIOMetadataNode(name);
        parent.appendChild(result);
        return result;
    }

    private static ImageProcessor.UnsupportedImageException invalid(String message) {
        return new ImageProcessor.UnsupportedImageException("UNDECODABLE", message);
    }
    private static ImageProcessor.UnsupportedImageException limit(String message) {
        return new ImageProcessor.UnsupportedImageException("DIMENSIONS_REJECTED", message);
    }

    private static final class Cursor {
        final byte[] bytes;
        int position;
        Cursor(byte[] bytes) { this.bytes = bytes; }
        int u8() {
            if (position >= bytes.length) throw invalid("GIF is truncated");
            return bytes[position++] & 255;
        }
        int u16() { return u8() | (u8() << 8); }
        void skip(int n) {
            if (n < 0 || n > bytes.length - position) throw invalid("GIF block is truncated");
            position += n;
        }
        byte[] take(int n) {
            int start = position;
            skip(n);
            return Arrays.copyOfRange(bytes, start, position);
        }
        void skipBlocks(boolean requireData) {
            boolean data = false;
            for (int n = u8(); n != 0; n = u8()) {
                skip(n);
                data = true;
            }
            if (requireData && !data) throw invalid("GIF frame has no image data");
        }
    }

    private static final class BoundedOutput extends ByteArrayOutputStream {
        @Override public synchronized void write(int value) {
            if (count >= MAX_BYTES) throw limit("GIF encoded size exceeds budget");
            super.write(value);
        }
        @Override public synchronized void write(byte[] bytes, int offset, int length) {
            if (length > MAX_BYTES - count) throw limit("GIF encoded size exceeds budget");
            super.write(bytes, offset, length);
        }
    }
}
