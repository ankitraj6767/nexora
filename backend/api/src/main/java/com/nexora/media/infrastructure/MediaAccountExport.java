package com.nexora.media.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the record of every image the account uploaded.
 *
 * <h2>The record, not the images — and this is a real gap, not a design</h2>
 * The archive lists each asset's dimensions, size, type, checksum, alt text, storage key and where it is attached.
 * It does not contain the photographs. That is the largest incomplete part of this export and it is stated as an
 * omission in the archive itself, in the README, and in {@code TODO.md}, because the alternative — saying nothing —
 * would leave somebody believing an archive that lists their photos contains them.
 *
 * <p>What it needs is not much and is deliberately not being faked: the archive would have to stream each original
 * out of the media bucket into the ZIP, which means the worker moves bytes proportional to an account's whole
 * upload history and the size ceiling has to be reconsidered. Presigned URLs are not a substitute — they expire in
 * minutes, so an archive full of them is an archive of dead links, which is worse than an honest absence.
 *
 * <h2>{@code sha256} is exported and {@code perceptual_hash} is not</h2>
 * Both are hashes of the same image and the distinction matters. {@code sha256} is a checksum: it lets somebody
 * verify that a file they still have is the file we hold, which is useful precisely because the file is not in the
 * archive. {@code perceptual_hash} is a similarity fingerprint used to recognise re-uploads of known-bad material,
 * and publishing its output for chosen inputs is how somebody works out what perturbation defeats it.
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

    private final TableExporter exporter;

    public MediaAccountExport(TableExporter exporter) {
        this.exporter = exporter;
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
        return Map.of("media_asset", ASSET_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset assets = sink.dataset("media_uploads",
                "Images you uploaded",
                "One row per upload: its size and dimensions, the alt text you wrote, where it is "
                        + "attached, and its SHA-256 checksum. If an upload was refused, "
                        + "rejection_reason says why.");
        exporter.exportBy("media_asset", ASSET_COLUMNS, "owner_id", userId, "created_at", assets::row);

        sink.omit("The image files themselves",
                "This archive lists what you uploaded but does not yet contain the pictures. We are not "
                        + "going to pretend otherwise: this is an incomplete part of the export and it is "
                        + "recorded as such. The sha256 column lets you check any copy you still have "
                        + "against ours.");
        sink.omit("The similarity fingerprint of each image, and internal scan results",
                "The fingerprint exists to recognise re-uploads of material we have already acted on, "
                        + "and publishing it for known pictures is how somebody works out how to alter one "
                        + "to get past it.");
    }
}
