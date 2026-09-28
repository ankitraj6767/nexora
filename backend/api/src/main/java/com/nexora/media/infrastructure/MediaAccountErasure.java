package com.nexora.media.infrastructure;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.platform.account.AccountErasure;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases media rows and the stored objects behind them.
 *
 * <h2>The objects matter more than the rows</h2>
 * Deleting {@code media_asset} removes the record that a photograph existed. It does not remove the photograph. An
 * erasure that drops the metadata and leaves the bytes in object storage is the worst possible outcome, because it
 * destroys the index that would have let us find them again to finish the job.
 *
 * <h2>Prefix delete, not key-by-key</h2>
 * Every key is {@code <ownerId>/<assetId>/<name>.<ext>}, so one prefix per bucket covers the account — including
 * objects whose {@code media_asset} row was already lost to an earlier partial failure, which is exactly the case
 * a key-by-key delete would miss. The rows are the wrong source of truth for "what bytes exist"; the bucket is.
 *
 * <h2>The prefix is listed afterwards to check it is actually empty</h2>
 * A delete that reports success without verification is how "we deleted your data" becomes untrue. S3 delete is
 * eventually consistent for listing in some configurations, so a non-empty listing is treated as a failure of this
 * participant rather than an error: the saga retries, and a second prefix delete of an empty prefix costs nothing.
 * The alternative — trusting the delete call — means the only way to discover a leftover is for somebody to find
 * it.
 *
 * <h2>A storage failure fails the participant</h2>
 * The rows are deleted in the transaction and the objects after it, so a storage failure leaves the rows removed
 * and the request {@code IN_PROGRESS}. That is why the prefix rather than the rows drives the object delete: the
 * retry does not need the rows to still be there.
 */
@Component
public class MediaAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(MediaAccountErasure.class);

    /** How many leftover keys to name in the failure message. Enough to diagnose, not enough to flood a log. */
    private static final int LEFTOVER_SAMPLE = 5;

    private final TableEraser eraser;
    private final ObjectStoragePort storage;
    private final NexoraProperties.Storage storageConfig;

    public MediaAccountErasure(TableEraser eraser,
                               ObjectStoragePort storage,
                               NexoraProperties properties) {
        this.eraser = eraser;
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
    public Set<String> tablesCovered() {
        // media_variant and media_upload_ticket cascade from media_asset. Declared so the coverage audit does
        // not report them as uncovered — it cannot see a foreign key.
        // media_caption too: both of its asset references cascade, and it has no user column of its own.
        return Set.of("media_asset", "media_variant", "media_upload_ticket", "media_caption");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = eraser.eraseBy("media_asset", "owner_id", userId);

        String prefix = userId + "/";
        int objects = 0;
        objects += erasePrefix(storageConfig.uploadsBucket(), prefix);
        objects += erasePrefix(storageConfig.mediaBucket(), prefix);

        log.info("Erased {} media row(s) and {} object(s) for {}", removed, objects, userId);
        return Result.of(removed + objects);
    }

    private int erasePrefix(String bucket, String prefix) {
        int deleted = storage.deletePrefix(bucket, prefix);

        List<String> leftover = storage.listPrefix(bucket, prefix, LEFTOVER_SAMPLE);
        if (!leftover.isEmpty()) {
            // Deliberately fatal for this participant. Reporting a completed deletion while objects remain is
            // the one failure this whole path exists to prevent.
            throw new IllegalStateException(
                    "Objects remain under %s/%s after deletion: %s".formatted(bucket, prefix, leftover));
        }
        return deleted;
    }
}
