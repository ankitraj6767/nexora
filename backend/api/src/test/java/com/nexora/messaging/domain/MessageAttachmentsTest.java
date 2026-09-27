package com.nexora.messaging.domain;

import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Collections;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** {@link MessageAttachments}: which kind a set of attachments makes a message. */
class MessageAttachmentsTest {

    private static final int MAX = 10;

    @Test
    @DisplayName("no attachments is a text message")
    void text() {
        assertThat(MessageAttachments.kindOf(List.of(), MAX)).isEqualTo(MessageEntity.Kind.TEXT);
        assertThat(MessageAttachments.kindOf(null, MAX)).isEqualTo(MessageEntity.Kind.TEXT);
    }

    @Test
    @DisplayName("a single asset takes its own kind")
    void single() {
        assertThat(MessageAttachments.kindOf(List.of("IMAGE"), MAX)).isEqualTo(MessageEntity.Kind.IMAGE);
        assertThat(MessageAttachments.kindOf(List.of("VIDEO"), MAX)).isEqualTo(MessageEntity.Kind.VIDEO);
        assertThat(MessageAttachments.kindOf(List.of("GIF"), MAX)).isEqualTo(MessageEntity.Kind.GIF);
        assertThat(MessageAttachments.kindOf(List.of("AUDIO"), MAX)).isEqualTo(MessageEntity.Kind.AUDIO);
        assertThat(MessageAttachments.kindOf(List.of("DOCUMENT"), MAX)).isEqualTo(MessageEntity.Kind.DOCUMENT);
    }

    @Test
    @DisplayName("an album of mixed visuals is IMAGE; an album of only videos is VIDEO")
    void albums() {
        assertThat(MessageAttachments.kindOf(List.of("IMAGE", "VIDEO", "GIF"), MAX))
                .isEqualTo(MessageEntity.Kind.IMAGE);
        assertThat(MessageAttachments.kindOf(List.of("VIDEO", "VIDEO"), MAX)).isEqualTo(MessageEntity.Kind.VIDEO);
    }

    @Test
    @DisplayName("up to the cap of visuals, and not one more")
    void cap() {
        assertThat(MessageAttachments.kindOf(Collections.nCopies(MAX, "IMAGE"), MAX))
                .isEqualTo(MessageEntity.Kind.IMAGE);
        assertThatThrownBy(() -> MessageAttachments.kindOf(Collections.nCopies(MAX + 1, "IMAGE"), MAX))
                .isInstanceOf(NexoraException.class);
    }

    @Test
    @DisplayName("a voice note or a document travels alone")
    void aloneOnly() {
        assertThatThrownBy(() -> MessageAttachments.kindOf(List.of("AUDIO", "IMAGE"), MAX))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> MessageAttachments.kindOf(List.of("DOCUMENT", "DOCUMENT"), MAX))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> MessageAttachments.kindOf(List.of("AUDIO", "AUDIO"), MAX))
                .isInstanceOf(NexoraException.class);
    }

    @Test
    @DisplayName("an unknown asset kind is refused rather than guessed")
    void unknown() {
        assertThatThrownBy(() -> MessageAttachments.kindOf(List.of("STICKER"), MAX))
                .isInstanceOf(NexoraException.class);
    }
}
