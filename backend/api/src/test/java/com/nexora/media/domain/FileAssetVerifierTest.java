package com.nexora.media.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** {@link FileAssetVerifier}: the declared type of a voice note or document must match its bytes. */
class FileAssetVerifierTest {

    private final FileAssetVerifier verifier = new FileAssetVerifier(
            new VideoProperties("disabled", null, null, 1, 0, null, null, 4));

    @Test
    @DisplayName("audio magic bytes per declared type")
    void audioMagic() {
        assertThat(FileAssetVerifier.audioMagicMatches("ID3\u0004rest".getBytes(StandardCharsets.ISO_8859_1),
                "audio/mpeg")).isTrue();
        assertThat(FileAssetVerifier.audioMagicMatches(new byte[] {(byte) 0xFF, (byte) 0xFB, 0, 0}, "audio/mpeg"))
                .isTrue();
        assertThat(FileAssetVerifier.audioMagicMatches("OggS\0\0\0\0".getBytes(StandardCharsets.ISO_8859_1),
                "audio/ogg")).isTrue();
        assertThat(FileAssetVerifier.audioMagicMatches(new byte[] {0x1A, 0x45, (byte) 0xDF, (byte) 0xA3, 0},
                "audio/webm")).isTrue();
        assertThat(FileAssetVerifier.audioMagicMatches("\0\0\0\u0020ftypM4A ".getBytes(StandardCharsets.ISO_8859_1),
                "audio/mp4")).isTrue();
        assertThat(FileAssetVerifier.audioMagicMatches(new byte[] {(byte) 0xFF, (byte) 0xF1, 0, 0}, "audio/aac"))
                .isTrue();
    }

    @Test
    @DisplayName("a file whose bytes are another format is not the declared audio type")
    void audioMismatch() {
        byte[] pdf = "%PDF-1.7 ...".getBytes(StandardCharsets.US_ASCII);
        assertThat(FileAssetVerifier.audioMagicMatches(pdf, "audio/mpeg")).isFalse();
        assertThat(FileAssetVerifier.audioMagicMatches("OggS\0\0".getBytes(StandardCharsets.ISO_8859_1),
                "audio/webm")).isFalse();
        assertThat(FileAssetVerifier.audioMagicMatches(new byte[] {1, 2}, "audio/ogg")).isFalse();
        assertThatThrownBy(() -> verifier.verifyAudio(pdf, "audio/mpeg", 60))
                .isInstanceOf(FileAssetVerifier.RejectedFileException.class)
                .extracting(e -> ((FileAssetVerifier.RejectedFileException) e).reason())
                .isEqualTo("CONTENT_MISMATCH");
    }

    @Test
    @DisplayName("without ffprobe a verified voice note has no duration rather than a guessed one")
    void noDurationWithoutProbe() {
        assertThat(verifier.ffprobeAvailable()).isFalse();
        assertThat(verifier.verifyAudio("OggS\0\0\0\0".getBytes(StandardCharsets.ISO_8859_1), "audio/ogg", 60))
                .isNull();
    }

    @Test
    @DisplayName("a PDF must start %PDF-")
    void pdf() {
        verifier.verifyDocument("%PDF-1.4\n...".getBytes(StandardCharsets.US_ASCII), "application/pdf");
        assertThatThrownBy(() -> verifier.verifyDocument("<html>".getBytes(StandardCharsets.US_ASCII),
                "application/pdf")).isInstanceOf(FileAssetVerifier.RejectedFileException.class);
    }

    @Test
    @DisplayName("plain text must be UTF-8 with no control bytes and no markup")
    void plainText() {
        assertThat(FileAssetVerifier.isPlainText("नमस्ते\nhello\tworld\r\n".getBytes(StandardCharsets.UTF_8)))
                .isTrue();
        assertThat(FileAssetVerifier.isPlainText(new byte[] {'a', 0, 'b'})).isFalse();
        assertThat(FileAssetVerifier.isPlainText(new byte[] {(byte) 0xC3, (byte) 0x28})).isFalse();
        assertThat(FileAssetVerifier.isPlainText("<!DOCTYPE html><script>x</script>"
                .getBytes(StandardCharsets.UTF_8))).isFalse();
        assertThat(FileAssetVerifier.isPlainText("<svg onload=alert(1)>".getBytes(StandardCharsets.UTF_8)))
                .isFalse();
    }

    @Test
    @DisplayName("an unlisted document type is never accepted")
    void unknownDocumentType() {
        assertThatThrownBy(() -> verifier.verifyDocument("PK\u0003\u0004".getBytes(StandardCharsets.ISO_8859_1),
                "application/zip")).isInstanceOf(FileAssetVerifier.RejectedFileException.class);
    }
}
