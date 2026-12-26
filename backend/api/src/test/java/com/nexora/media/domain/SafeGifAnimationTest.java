package com.nexora.media.domain;

import org.junit.jupiter.api.Test;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageTypeSpecifier;
import javax.imageio.metadata.IIOMetadataNode;
import javax.imageio.stream.MemoryCacheImageInputStream;
import javax.imageio.stream.MemoryCacheImageOutputStream;
import java.awt.image.BufferedImage;
import java.awt.image.IndexColorModel;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

import static org.assertj.core.api.Assertions.*;

class SafeGifAnimationTest {
    private static final String STREAM = "javax_imageio_gif_stream_1.0";
    private static final String IMAGE = "javax_imageio_gif_image_1.0";

    @Test
    void reencodesActualFramesAndKeepsOnlySafeAnimationMetadata() throws Exception {
        byte[] source = gif(3, 7);
        var processor = new ImageProcessor();
        var probe = processor.probe(source, "image/gif");
        assertThat(probe.isAnimated()).isTrue();
        assertThat(probe.frames()).isEqualTo(3);
        assertThat(probe.width()).isEqualTo(8);
        assertThat(probe.height()).isEqualTo(8);
        var ladder = processor.deriveRenditions(source, probe);
        var original = ladder.stream().filter(r -> r.variant() == MediaVariantEntity.Variant.ORIGINAL)
                .findFirst().orElseThrow();
        assertThat(original.contentType()).isEqualTo("image/gif");
        assertThat(original.bytes()).isNotEqualTo(source);
        assertThat(new String(original.bytes(), StandardCharsets.ISO_8859_1))
                .doesNotContain("PRIVATE_METADATA_FIXTURE", "UNTRUSTD", "TRAILING_FIXTURE");
        assertThat(processor.probe(original.bytes(), "image/gif").frames()).isEqualTo(3);
        assertThat(ladder).anyMatch(r -> r.variant() == MediaVariantEntity.Variant.THUMB
                && (r.contentType().equals("image/png") || r.contentType().equals("image/jpeg")));

        var reader = ImageIO.getImageReadersByFormatName("gif").next();
        var sourceReader = ImageIO.getImageReadersByFormatName("gif").next();
        try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(original.bytes()));
             var sourceInput = new MemoryCacheImageInputStream(new ByteArrayInputStream(source))) {
            reader.setInput(input, false, false);
            sourceReader.setInput(sourceInput,false,false);
            for (int i=0;i<3;i++) {
                var actual = reader.read(i);
                var expected = sourceReader.read(i);
                assertThat(actual.getRGB(0,0,actual.getWidth(),actual.getHeight(),null,0,actual.getWidth()))
                        .containsExactly(expected.getRGB(0,0,expected.getWidth(),expected.getHeight(),null,0,expected.getWidth()));
            }
            assertThat(reader.getNumImages(true)).isEqualTo(3);
            assertThat(reader.read(0).getRGB(0,0) & 0xffffff).isEqualTo(0xff0000);
            var second = reader.read(1);
            assertThat(second.getRGB(0,0) & 0xffffff).isEqualTo(0x00ff00);
            assertThat(second.getRGB(1,1) >>> 24).isZero();
            assertThat(second.getWidth()).isEqualTo(4);
            assertThat(second.getHeight()).isEqualTo(4);
            var tree = (IIOMetadataNode) reader.getImageMetadata(1).getAsTree(IMAGE);
            var descriptor = node(tree, "ImageDescriptor");
            assertThat(descriptor.getAttribute("imageLeftPosition")).isEqualTo("2");
            assertThat(descriptor.getAttribute("imageTopPosition")).isEqualTo("1");
            var control = node(tree, "GraphicControlExtension");
            assertThat(control.getAttribute("delayTime")).isEqualTo("7");
            assertThat(control.getAttribute("disposalMethod")).isEqualTo("restoreToPrevious");
            assertThat(reader.read(2).getRGB(0,0) & 0xffffff).isEqualTo(0x0000ff);
        } finally {
            reader.dispose();
            sourceReader.dispose();
        }
    }

    @Test
    void singleFrameGifRemainsActualGifRatherThanPretendingAnimation() throws Exception {
        var processor = new ImageProcessor();
        byte[] source = gif(1, 7);
        var probe = processor.probe(source,"image/gif");
        assertThat(probe.isAnimated()).isFalse();
        var result = processor.deriveRenditions(source,probe).stream()
                .filter(r -> r.variant() == MediaVariantEntity.Variant.ORIGINAL).findFirst().orElseThrow();
        assertThat(result.contentType()).isEqualTo("image/gif");
        assertThat(processor.probe(result.bytes(), "image/gif").frames()).isEqualTo(1);
    }

    @Test
    void rejectsFrameAndDurationBudgetsBeforeDecoding() throws Exception {
        var processor = new ImageProcessor();
        assertThatThrownBy(() -> processor.probe(gif(101, 1), "image/gif"))
                .isInstanceOf(ImageProcessor.UnsupportedImageException.class)
                .extracting(e -> ((ImageProcessor.UnsupportedImageException)e).reason()).isEqualTo("DIMENSIONS_REJECTED");
        assertThatThrownBy(() -> processor.probe(gif(1, 6001), "image/gif"))
                .isInstanceOf(ImageProcessor.UnsupportedImageException.class)
                .extracting(e -> ((ImageProcessor.UnsupportedImageException)e).reason()).isEqualTo("DIMENSIONS_REJECTED");
        byte[] oversized = gif(1, 7);
        oversized[6] = (byte)0x40; oversized[7] = (byte)0x1f; // 8000 × 8000
        oversized[8] = (byte)0x40; oversized[9] = (byte)0x1f;
        assertThatThrownBy(() -> processor.probe(oversized,"image/gif"))
                .isInstanceOf(ImageProcessor.UnsupportedImageException.class)
                .extracting(e -> ((ImageProcessor.UnsupportedImageException)e).reason()).isEqualTo("DIMENSIONS_REJECTED");
    }

    @Test
    void malformedOrTruncatedGifIsNotSilentlyFlattened() throws Exception {
        byte[] valid = gif(2, 7);
        int trailer = valid.length - "TRAILING_FIXTURE".length() - 1;
        byte[] truncated = Arrays.copyOf(valid, trailer);
        assertThatThrownBy(() -> new ImageProcessor().probe(truncated, "image/gif"))
                .isInstanceOf(ImageProcessor.UnsupportedImageException.class)
                .extracting(e -> ((ImageProcessor.UnsupportedImageException)e).reason()).isEqualTo("UNDECODABLE");
    }

    private static byte[] gif(int count, int delay) throws Exception {
        byte[] colors = {(byte)0, (byte)255, 0, 0};
        var palette = new IndexColorModel(2, 4, colors, new byte[]{0,0,(byte)255,0},
                new byte[]{0,0,0,(byte)255},0);
        var buffer = new ByteArrayOutputStream();
        var writer = ImageIO.getImageWritersByFormatName("gif").next();
        try (var output = new MemoryCacheImageOutputStream(buffer)) {
            writer.setOutput(output);
            var param = writer.getDefaultWriteParam();
            var stream = writer.getDefaultStreamMetadata(param);
            var tree = (IIOMetadataNode) stream.getAsTree(STREAM);
            var logical = node(tree,"LogicalScreenDescriptor");
            logical.setAttribute("logicalScreenWidth","8");
            logical.setAttribute("logicalScreenHeight","8");
            logical.setAttribute("colorResolution","8");
            logical.setAttribute("pixelAspectRatio","0");
            var global = node(tree,"GlobalColorTable");
            global.setAttribute("sizeOfGlobalColorTable","4");
            global.setAttribute("backgroundColorIndex","0");
            global.setAttribute("sortFlag","FALSE");
            fixturePalette(global,palette);
            stream.setFromTree(STREAM,tree);
            writer.prepareWriteSequence(stream);
            for (int i=0; i<count; i++) {
                int side = i == 0 ? 8 : 4;
                var image = new BufferedImage(side,side,BufferedImage.TYPE_BYTE_INDEXED,palette);
                int color = i % 3 + 1;
                for (int y=0;y<side;y++) for (int x=0;x<side;x++) image.getRaster().setSample(x,y,0,color);
                if (i>0) image.getRaster().setSample(1,1,0,0);
                var meta = writer.getDefaultImageMetadata(ImageTypeSpecifier.createFromRenderedImage(image),param);
                var frame = (IIOMetadataNode)meta.getAsTree(IMAGE);
                var descriptor = node(frame,"ImageDescriptor");
                descriptor.setAttribute("imageLeftPosition",i == 0 ? "0" : "2");
                descriptor.setAttribute("imageTopPosition",i == 0 ? "0" : "1");
                descriptor.setAttribute("interlaceFlag","FALSE");
                var local = node(frame,"LocalColorTable");
                local.setAttribute("sizeOfLocalColorTable","4");
                local.setAttribute("sortFlag","FALSE");
                fixturePalette(local,palette);
                var control = node(frame,"GraphicControlExtension");
                control.setAttribute("delayTime",Integer.toString(delay));
                control.setAttribute("disposalMethod",i == 1 ? "restoreToPrevious" : "doNotDispose");
                control.setAttribute("transparentColorFlag","TRUE");
                control.setAttribute("transparentColorIndex","0");
                if (i == 0) {
                    var apps = node(frame,"ApplicationExtensions");
                    var loop = new IIOMetadataNode("ApplicationExtension");
                    loop.setAttribute("applicationID","NETSCAPE");
                    loop.setAttribute("authenticationCode","2.0");
                    loop.setUserObject(new byte[]{1,3,0});
                    apps.appendChild(loop);
                    var unknown = new IIOMetadataNode("ApplicationExtension");
                    unknown.setAttribute("applicationID","UNTRUSTD");
                    unknown.setAttribute("authenticationCode","000");
                    unknown.setUserObject(new byte[]{9,8,7});
                    apps.appendChild(unknown);
                    var comments = node(frame,"CommentExtensions");
                    var comment = new IIOMetadataNode("CommentExtension");
                    comment.setAttribute("value","PRIVATE_METADATA_FIXTURE");
                    comments.appendChild(comment);
                }
                meta.setFromTree(IMAGE,frame);
                writer.writeToSequence(new IIOImage(image,null,meta),param);
                image.flush();
            }
            writer.endWriteSequence();
            output.flush();
        } finally {
            writer.dispose();
        }
        buffer.write("TRAILING_FIXTURE".getBytes(StandardCharsets.US_ASCII));
        return buffer.toByteArray();
    }

    private static void fixturePalette(IIOMetadataNode table,IndexColorModel model) {
        while(table.hasChildNodes()) table.removeChild(table.getFirstChild());
        for(int i=0;i<4;i++) {
            var entry=new IIOMetadataNode("ColorTableEntry");
            entry.setAttribute("index",Integer.toString(i));
            entry.setAttribute("red",Integer.toString(model.getRed(i)));
            entry.setAttribute("green",Integer.toString(model.getGreen(i)));
            entry.setAttribute("blue",Integer.toString(model.getBlue(i)));
            table.appendChild(entry);
        }
    }

    private static IIOMetadataNode node(IIOMetadataNode parent,String name) {
        for(int i=0;i<parent.getLength();i++) {
            if(name.equals(parent.item(i).getNodeName())) return (IIOMetadataNode)parent.item(i);
        }
        var result = new IIOMetadataNode(name);
        parent.appendChild(result);
        return result;
    }
}
