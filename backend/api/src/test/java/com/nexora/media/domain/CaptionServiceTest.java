package com.nexora.media.domain;

import com.nexora.media.infrastructure.CaptionRepository;
import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InOrder;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Captions on a video: owner only, one per language, BCP-47 validated, plain labels. */
class CaptionServiceTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID OWNER = Uuid7.generate();
    private static final UUID STRANGER = Uuid7.generate();

    private final MediaAssetRepository assets = mock(MediaAssetRepository.class);
    private final CaptionRepository captions = mock(CaptionRepository.class);
    private final HlsService hls = mock(HlsService.class);
    private final ObjectStoragePort storage = mock(ObjectStoragePort.class);
    private final CaptionService service = new CaptionService(assets, captions, hls, storage,
            PropertiesFixture.defaults(), CaptionProperties.defaults(), Clock.fixed(NOW, ZoneOffset.UTC));

    @Nested
    @DisplayName("language tags")
    class Languages {

        @ParameterizedTest(name = "{0} -> {1}")
        @CsvSource({
                "en, en",
                "EN-gb, en-GB",
                "pt_BR, pt-BR",
                "zh-hant-tw, zh-Hant-TW",
                "' es-419 ', es-419",
                "de-DE-1996, de-DE-1996",
        })
        void canonicalised(String raw, String canonical) {
            assertThat(CaptionService.canonicalLanguage(raw)).contains(canonical);
        }

        @ParameterizedTest
        @ValueSource(strings = {"", "e", "english", "en--GB", "en-", "x-klingon", "en-u-ca-buddhist", "en-x-private",
                "en GB", "en\"", "123", "en-GB-<script>", "a-very-very-very-long-language-tag-indeed-xx"})
        void refused(String raw) {
            assertThat(CaptionService.canonicalLanguage(raw)).isEmpty();
        }

        @Test
        void nullRefused() {
            assertThat(CaptionService.canonicalLanguage(null)).isEmpty();
        }
    }

    @Nested
    @DisplayName("labels")
    class Labels {

        @Test
        void acceptsPlainText() {
            assertThat(CaptionService.validLabel("  Español (CC) ")).isEqualTo("Español (CC)");
        }

        @ParameterizedTest
        @ValueSource(strings = {"", "   ", "Eng\"lish", "line\nbreak", "tab\there", "bell\u0007", "c1\u0085"})
        void refusesQuotesControlsAndEmpty(String raw) {
            assertThatThrownBy(() -> CaptionService.validLabel(raw)).isInstanceOf(NexoraException.class);
        }

        @Test
        void refusesOverLong() {
            assertThatThrownBy(() -> CaptionService.validLabel("x".repeat(81))).isInstanceOf(NexoraException.class);
        }
    }

    @Nested
    @DisplayName("attach")
    class Attach {

        private final MediaAssetEntity video = asset(OWNER, MediaAssetEntity.Kind.VIDEO, true);
        private final MediaAssetEntity caption = asset(OWNER, MediaAssetEntity.Kind.CAPTION, true);

        @Test
        @DisplayName("attaches the caller's ready caption to the caller's video and marks the asset attached")
        void attaches() {
            stub(video, caption);
            when(captions.findByCaptionAssetId(caption.getId())).thenReturn(Optional.empty());
            when(captions.findByVideoAssetIdAndLanguage(video.getId(), "en-GB")).thenReturn(Optional.empty());
            when(captions.save(any())).thenAnswer(call -> call.getArgument(0));
            when(hls.captionUrl(eq(video.getId()), eq("en-GB"), any())).thenReturn("https://api.test/signed.vtt");

            CaptionService.CaptionView view = service.attach(principal(OWNER), video.getId(), caption.getId(),
                    "en-gb", "English (UK)");

            assertThat(view.language()).isEqualTo("en-GB");
            assertThat(view.url()).isEqualTo("https://api.test/signed.vtt");
            assertThat(caption.getAttachedToType()).isEqualTo(MediaAssetEntity.AttachmentType.VIDEO_CAPTION);
            assertThat(caption.getAttachedToId()).isEqualTo(video.getId());
        }

        @Test
        @DisplayName("somebody else's video or caption is MEDIA_NOT_FOUND, like an absent one")
        void ownerOnly() {
            MediaAssetEntity theirs = asset(STRANGER, MediaAssetEntity.Kind.VIDEO, true);
            stub(theirs, caption);
            assertNotFound(() -> service.attach(principal(OWNER), theirs.getId(), caption.getId(), "en", "English"));

            MediaAssetEntity theirCaption = asset(STRANGER, MediaAssetEntity.Kind.CAPTION, true);
            stub(video, theirCaption);
            assertNotFound(() -> service.attach(principal(OWNER), video.getId(), theirCaption.getId(), "en", "E"));
            verify(captions, never()).save(any());
        }

        @Test
        @DisplayName("an image is not a video, and a video is not a caption file")
        void kinds() {
            MediaAssetEntity image = asset(OWNER, MediaAssetEntity.Kind.IMAGE, true);
            stub(image, caption);
            assertThatThrownBy(() -> service.attach(principal(OWNER), image.getId(), caption.getId(), "en", "E"))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.VALIDATION_FAILED);

            MediaAssetEntity otherVideo = asset(OWNER, MediaAssetEntity.Kind.VIDEO, true);
            stub(video, otherVideo);
            assertThatThrownBy(() -> service.attach(principal(OWNER), video.getId(), otherVideo.getId(), "en", "E"))
                    .isInstanceOf(NexoraException.class);
        }

        @Test
        @DisplayName("a caption file still processing is a conflict; a rejected one is a validation error")
        void notReady() {
            MediaAssetEntity processing = asset(OWNER, MediaAssetEntity.Kind.CAPTION, false);
            stub(video, processing);
            assertThatThrownBy(() -> service.attach(principal(OWNER), video.getId(), processing.getId(), "en", "E"))
                    .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.CONFLICT);

            MediaAssetEntity rejected = asset(OWNER, MediaAssetEntity.Kind.CAPTION, false);
            rejected.markRejected("CAPTION_BAD_TIMING");
            stub(video, rejected);
            assertThatThrownBy(() -> service.attach(principal(OWNER), video.getId(), rejected.getId(), "en", "E"))
                    .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
        }

        @Test
        @DisplayName("re-attaching a language replaces the old track, deleting and flushing before the insert")
        void replacesLanguage() {
            stub(video, caption);
            MediaAssetEntity oldFile = asset(OWNER, MediaAssetEntity.Kind.CAPTION, true);
            MediaCaptionEntity old = new MediaCaptionEntity(Uuid7.generate(), video.getId(), oldFile.getId(), "en",
                    "English", NOW.minusSeconds(3600));
            when(assets.findLive(oldFile.getId())).thenReturn(Optional.of(oldFile));
            when(captions.findByCaptionAssetId(caption.getId())).thenReturn(Optional.empty());
            when(captions.findByVideoAssetIdAndLanguage(video.getId(), "en")).thenReturn(Optional.of(old));
            when(captions.save(any())).thenAnswer(call -> call.getArgument(0));

            service.attach(principal(OWNER), video.getId(), caption.getId(), "en", "English v2");

            InOrder order = inOrder(captions);
            order.verify(captions).delete(old);
            order.verify(captions).flush();
            order.verify(captions).save(any(MediaCaptionEntity.class));
            assertThat(oldFile.isDeleted()).isTrue();
        }

        @Test
        @DisplayName("a caption file already on another track is a conflict")
        void alreadyUsed() {
            stub(video, caption);
            when(captions.findByCaptionAssetId(caption.getId())).thenReturn(Optional.of(new MediaCaptionEntity(
                    Uuid7.generate(), Uuid7.generate(), caption.getId(), "fr", "Français", NOW)));
            assertThatThrownBy(() -> service.attach(principal(OWNER), video.getId(), caption.getId(), "en", "E"))
                    .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.CONFLICT);
        }

        @Test
        @DisplayName("more languages than the ceiling is refused")
        void tooMany() {
            stub(video, caption);
            when(captions.findByCaptionAssetId(caption.getId())).thenReturn(Optional.empty());
            when(captions.findByVideoAssetIdAndLanguage(video.getId(), "en")).thenReturn(Optional.empty());
            when(captions.countByVideoAssetId(video.getId())).thenReturn(30L);
            assertThatThrownBy(() -> service.attach(principal(OWNER), video.getId(), caption.getId(), "en", "E"))
                    .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
        }
    }

    @Test
    @DisplayName("delete removes the row and the caption asset; an absent language is a no-op")
    void delete() {
        MediaAssetEntity video = asset(OWNER, MediaAssetEntity.Kind.VIDEO, true);
        MediaAssetEntity file = asset(OWNER, MediaAssetEntity.Kind.CAPTION, true);
        when(assets.findLive(video.getId())).thenReturn(Optional.of(video));
        when(assets.findLive(file.getId())).thenReturn(Optional.of(file));
        MediaCaptionEntity row = new MediaCaptionEntity(Uuid7.generate(), video.getId(), file.getId(), "en", "E", NOW);
        when(captions.findByVideoAssetIdAndLanguage(video.getId(), "en")).thenReturn(Optional.of(row));

        service.delete(principal(OWNER), video.getId(), "EN");
        verify(captions).delete(row);
        assertThat(file.isDeleted()).isTrue();

        when(captions.findByVideoAssetIdAndLanguage(video.getId(), "fr")).thenReturn(Optional.empty());
        service.delete(principal(OWNER), video.getId(), "fr");
        verify(storage).deletePrefix(anyString(), eq(OWNER + "/" + file.getId() + "/"));
    }

    // ------------------------------------------------------------------ fixtures

    private void stub(MediaAssetEntity video, MediaAssetEntity caption) {
        when(assets.findLive(video.getId())).thenReturn(Optional.of(video));
        when(assets.findLive(caption.getId())).thenReturn(Optional.of(caption));
    }

    private static MediaAssetEntity asset(UUID owner, MediaAssetEntity.Kind kind, boolean ready) {
        UUID id = Uuid7.generate();
        MediaAssetEntity asset = MediaAssetEntity.pending(id, owner, kind, owner + "/" + id + "/original.bin",
                kind == MediaAssetEntity.Kind.CAPTION ? "text/vtt" : "video/mp4", 100, NOW);
        if (ready) {
            asset.markUploaded(100, NOW);
            asset.markProcessing();
            asset.markReady(NOW);
        }
        return asset;
    }

    private static void assertNotFound(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.MEDIA_NOT_FOUND);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
