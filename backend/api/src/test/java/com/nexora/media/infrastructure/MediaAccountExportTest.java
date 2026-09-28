package com.nexora.media.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.ExportFileSink;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.Mockito;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.doAnswer;

/**
 * MediaAccountExport registers each ORIGINAL rendition as an archive file, fetched lazily from the media bucket.
 *
 * <p>TableExporter is mocked, so the SQL itself is not run here; what is checked is what the participant does with the
 * rows it gets and that the bytes come from storage only when the archive asks.
 */
@DisplayName("media export: originals")
class MediaAccountExportTest {

    @TempDir
    Path temp;

    private final TableExporter exporter = Mockito.mock(TableExporter.class);
    private final InMemoryObjectStorage storage = new InMemoryObjectStorage();
    private final MediaAccountExport export =
            new MediaAccountExport(exporter, storage, PropertiesFixture.defaults());

    /** A sink with the file capability that records what was registered. */
    private static final class RecordingSink implements AccountExport.Sink, ExportFileSink {
        final List<String> omissions = new ArrayList<>();
        final List<Object[]> files = new ArrayList<>();

        @Override
        public AccountExport.Dataset dataset(String name, String title, String description) {
            return new AccountExport.Dataset() {
                @Override
                public void row(Map<String, ?> row) {
                }

                @Override
                public long rowCount() {
                    return 0;
                }
            };
        }

        @Override
        public void omit(String what, String why) {
            omissions.add(what);
        }

        @Override
        public void file(String kind, String id, String fileName, String contentType, long declaredBytes,
                         FileSource source) {
            files.add(new Object[]{kind, id, fileName, contentType, declaredBytes, source});
        }
    }

    @SuppressWarnings("unchecked")
    private void originalsQueryReturns(List<Map<String, Object>> rows, long videos) {
        doAnswer(invocation -> {
            String sql = invocation.getArgument(0);
            Consumer<Map<String, Object>> sink = invocation.getArgument(3);
            if (sql.contains("media_variant")) {
                rows.forEach(sink);
            } else {
                sink.accept(Map.of("videos", videos));
            }
            return (long) rows.size();
        }).when(exporter).exportQuery(anyString(), any(), any(), any());
    }

    @Test
    @DisplayName("registers each original under files/media/<assetId>.<ext>, fetched from the media bucket on demand")
    void registersOriginals() throws Exception {
        UUID owner = Uuid7.generate();
        UUID asset = Uuid7.generate();
        String key = owner + "/" + asset + "/original.webp";
        byte[] bytes = {1, 2, 3, 4};
        storage.put("nexora-media", key, bytes);
        originalsQueryReturns(List.of(Map.of("asset_id", asset, "storage_key", key,
                "content_type", "image/webp", "byte_size", 4L)), 0);

        RecordingSink sink = new RecordingSink();
        export.export(owner, sink);

        assertThat(sink.files).hasSize(1);
        Object[] file = sink.files.get(0);
        assertThat(file[0]).isEqualTo("media");
        assertThat(file[1]).isEqualTo(asset.toString());
        assertThat(file[2]).isEqualTo(asset + ".webp");
        assertThat(file[4]).isEqualTo(4L);

        Path target = temp.resolve("out.bin");
        ((ExportFileSink.FileSource) file[5]).copyTo(target, 4);
        assertThat(Files.readAllBytes(target)).isEqualTo(bytes);
        assertThat(sink.omissions).doesNotContain("The files themselves");
    }

    @Test
    @DisplayName("states that videos keep no original, when the account has any")
    void videosAreAnOmission() {
        originalsQueryReturns(List.of(), 2);
        RecordingSink sink = new RecordingSink();
        export.export(Uuid7.generate(), sink);
        assertThat(sink.omissions).contains("Your uploaded videos as files");
    }

    @Test
    @DisplayName("declares the rendition columns it reads, so a rename fails the export loudly")
    void declaresVariantColumns() {
        assertThat(export.disclosedColumns()).containsKeys("media_asset", "media_variant");
        assertThat(export.disclosedColumns().get("media_variant")).doesNotContain("id");
    }

    @Test
    @DisplayName("an extension is taken from the key only when it is a plain short one")
    void extensions() {
        assertThat(MediaAccountExport.extensionOf("a/b/original.JPG")).isEqualTo("jpg");
        assertThat(MediaAccountExport.extensionOf("a/b/original")).isEqualTo("bin");
        assertThat(MediaAccountExport.extensionOf("a.b/original")).isEqualTo("bin");
        assertThat(MediaAccountExport.extensionOf("a/b/original.tar-gz")).isEqualTo("bin");
    }

    @Test
    @DisplayName("without the file capability it states the omission, as before")
    void plainSink() {
        originalsQueryReturns(List.of(), 0);
        List<String> omissions = new ArrayList<>();
        export.export(Uuid7.generate(), new AccountExport.Sink() {
            @Override
            public AccountExport.Dataset dataset(String name, String title, String description) {
                return Mockito.mock(AccountExport.Dataset.class);
            }

            @Override
            public void omit(String what, String why) {
                omissions.add(what);
            }
        });
        assertThat(omissions).contains("The files themselves");
        Mockito.verify(exporter, Mockito.never()).exportQuery(argThat(sql -> sql.contains("media_variant")),
                any(), any(), any());
    }
}
