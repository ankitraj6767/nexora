package com.nexora.media.infrastructure;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.users.api.ExportFileSink;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the record of every file the account uploaded, and the originals themselves.
 *
 * <h2>The originals are in the archive</h2>
 * Every live asset with an {@code ORIGINAL} rendition in the media bucket is registered with the archive's file
 * capability ({@link ExportFileSink}) and lands at {@code files/media/<assetId>.<ext>}; the part's {@code manifest.json}
 * maps each asset id to its file. Nothing is fetched while this participant runs: the archive streams each object out
 * of storage ({@link ObjectStoragePort#downloadForProcessing}, object → local file → ZIP, never the heap) when it
 * assembles the part the file was planned into, after the read-only transaction has closed. Presigned URLs are still
 * not a substitute — they expire in minutes, so an archive full of them is an archive of dead links.
 *
 * <p>What "original" means is stated in the archive: for an image it is the normalised full-size rendition the
 * pipeline keeps (metadata such as GPS stripped at upload), not the uploaded byte stream, which is deleted once the
 * asset is processed. A video keeps no original at all — only its poster and streaming renditions — so videos are
 * listed and stated as an omission rather than exported as a pile of stream segments.
 *
 * <h2>{@code sha256} is exported and {@code perceptual_hash} is not</h2>
 * Both are hashes of the same image and the distinction matters. {@code sha256} is a checksum: it lets somebody
 * verify that a file they still have is the file we hold. {@code perceptual_hash} is a similarity fingerprint used to
 * recognise re-uploads of known-bad material, and publishing its output for chosen inputs is how somebody works out
 * what perturbation defeats it.
 *
 * <p>{@code scan_verdict} and {@code processing_error} are also held back, but {@code rejection_reason} is not:
 * a person whose upload was refused is entitled to know it was refused and why, and that column is the part of the
 * pipeline's state that was always meant to be shown to them.
 */
@Component
public class MediaAccountExport implements AccountExport {

    private static final List<String> ASSET_COLUMNS = List.of(
            "id", "kind", "status", "storage_key", "content_type", "byte_size", "width", "height",
            "duration_ms", "sha256", "blurhash", "alt_text", "rejection_reason",
            "attached_to_type", "attached_to_id", "created_at", "uploaded_at", "ready_at",
            "deleted_at");

    /** The rendition columns the originals query reads; declared so a rename fails the export loudly. */
    private static final List<String> VARIANT_COLUMNS = List.of(
            "asset_id", "variant", "storage_key", "content_type", "byte_size");

    /**
     * Live assets that have an ORIGINAL rendition, oldest first. A compile-time constant, as
     * {@link TableExporter#exportQuery} requires; the owner is the only bound value.
     */
    private static final String ORIGINALS_SQL = """
            SELECT a.id AS asset_id, v.storage_key, v.content_type, v.byte_size
              FROM media_asset a
              JOIN media_variant v ON v.asset_id = a.id AND v.variant = 'ORIGINAL'
             WHERE a.owner_id = ? AND a.deleted_at IS NULL
             ORDER BY a.created_at, a.id
            """;

    private static final List<String> ORIGINALS_COLUMNS = List.of(
            "asset_id", "storage_key", "content_type", "byte_size");

    private static final String VIDEOS_SQL = """
            SELECT count(*) AS videos
              FROM media_asset a
             WHERE a.owner_id = ? AND a.deleted_at IS NULL AND a.kind = 'VIDEO'
            """;

    private final TableExporter exporter;
    private final ObjectStoragePort storage;
    private final NexoraProperties.Storage storageConfig;

    public MediaAccountExport(TableExporter exporter, ObjectStoragePort storage, NexoraProperties properties) {
        this.exporter = exporter;
        this.storage = storage;
        this.storageConfig = properties.storage();
    }

    @Override
    public String participantName() {
        return "media";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("media_asset", ASSET_COLUMNS, "media_variant", VARIANT_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset assets = sink.dataset("media_uploads",
                "Files you uploaded",
                "One row per upload: its size and dimensions, the alt text you wrote, where it is "
                        + "attached, and its SHA-256 checksum. If an upload was refused, "
                        + "rejection_reason says why. The files themselves are under files/media/, named by id.");
        exporter.exportBy("media_asset", ASSET_COLUMNS, "owner_id", userId, "created_at", assets::row);

        if (sink instanceof ExportFileSink files) {
            String bucket = storageConfig.mediaBucket();
            exporter.exportQuery(ORIGINALS_SQL, ORIGINALS_COLUMNS, new Object[]{userId}, row -> {
                String assetId = String.valueOf(row.get("asset_id"));
                String key = (String) row.get("storage_key");
                Object size = row.get("byte_size");
                files.file("media", assetId, assetId + "." + extensionOf(key),
                        (String) row.get("content_type"),
                        size instanceof Number number ? number.longValue() : -1L,
                        (target, maxBytes) -> storage.downloadForProcessing(bucket, key, target, maxBytes));
            });
            sink.omit("For pictures, the exact file you uploaded",
                    "What is included is the full-size original we keep, re-encoded when it was processed so "
                            + "that metadata such as location was removed. The uploaded byte stream itself is "
                            + "deleted once processing finishes, so there is no other copy to give you.");
        } else {
            sink.omit("The files themselves",
                    "This archive lists what you uploaded but does not contain the files. The sha256 column "
                            + "lets you check any copy you still have against ours.");
        }

        long[] videos = {0};
        exporter.exportQuery(VIDEOS_SQL, List.of("videos"), new Object[]{userId},
                row -> videos[0] = ((Number) row.get("videos")).longValue());
        if (videos[0] > 0) {
            sink.omit("Your uploaded videos as files",
                    "We do not keep the video file you uploaded: once it is processed only the streaming "
                            + "versions and a poster image remain. Each video is still listed in media_uploads.");
        }

        sink.omit("The similarity fingerprint of each image, and internal scan results",
                "The fingerprint exists to recognise re-uploads of material we have already acted on, "
                        + "and publishing it for known pictures is how somebody works out how to alter one "
                        + "to get past it.");
    }

    /** The stored key's extension ({@code .../original.jpg}), or {@code bin} when it has none worth trusting. */
    static String extensionOf(String storageKey) {
        if (storageKey == null) {
            return "bin";
        }
        int dot = storageKey.lastIndexOf('.');
        int slash = storageKey.lastIndexOf('/');
        if (dot < 0 || dot < slash || dot == storageKey.length() - 1) {
            return "bin";
        }
        String extension = storageKey.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
        boolean plain = extension.length() <= 5
                && extension.chars().allMatch(c -> (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'));
        return plain ? extension : "bin";
    }
}
