package com.nexora.users.infrastructure;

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
 * Erases the settings {@code users} owns: notification preferences and onboarding state — and destroys every data
 * export archive the account ever produced.
 *
 * <p>Small, but it is the participant this module owes the saga in the same way every other module does. Writing the
 * saga and quietly skipping its own tables would be the specific failure the participant pattern exists to make
 * visible.
 *
 * <h2>The export archives are the important part of this participant</h2>
 * An export archive is a complete copy of an account in a single ZIP. If one survives the deletion of the account it
 * describes, then everything else the saga did was pointless: the fifteen other participants removed the rows and one
 * object in a bucket still holds all of it. It is the single worst leftover the system can produce.
 *
 * <p>{@code MediaAccountErasure} does not cover this. It clears the uploads and media buckets, which is its own
 * module's storage; the exports bucket belongs to the data-request path, and that is this module. The delete is by
 * prefix rather than by key for the same reason media's is: {@code DataExportWorker} keys archives
 * {@code {userId}/{requestId}/export.zip}, so one prefix covers every archive including any whose request row was
 * lost to an earlier partial failure. The rows are the wrong source of truth for what bytes exist; the bucket is.
 *
 * <p>The prefix is listed afterwards to check it is genuinely empty, and a leftover fails the participant so the saga
 * retries. A delete that reports success without verification is how "we deleted your data" becomes untrue.
 *
 * <h2>{@code privacy_data_request} is deliberately not erased, but its export columns are cleared</h2>
 * The deletion request is the record that the deletion happened, what was retained and when the last backup
 * containing the data expires. Erasing it as part of the deletion it is describing would remove the only proof the
 * request was honoured — and it would do so at the exact moment the saga still needs the row to mark itself
 * complete.
 *
 * <p>It is instead pruned by retention: the row and its {@code retention_exceptions} outlive the account by design,
 * are named in the completion notice, and hold no content — a type, a status and two timestamps. Same for
 * {@code privacy_deletion_replay}, which exists precisely so that a restore from an old backup does not resurrect
 * the person we just erased. Erasing the replay register on erasure would be self-defeating in the most literal
 * way available.
 *
 * <p>What is cleared on those retained rows is {@code export_object_key} and {@code export_expires_at}, because the
 * objects they name have just been destroyed. Leaving them would produce a retained row advertising a download that
 * cannot happen, and would leave a stale key that any future storage sweep would try to interpret.
 * {@code manifest_hash} is kept: it is 32 bytes, it is not a copy of anything, and it is the only way to confirm
 * that an archive somebody downloaded before the deletion is the one we produced.
 */
@Component
public class UserSettingsAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(UserSettingsAccountErasure.class);

    /** How many leftover keys to name in a failure. Enough to diagnose, not enough to flood a log. */
    private static final int LEFTOVER_SAMPLE = 5;

    private final TableEraser eraser;
    private final ObjectStoragePort storage;
    private final NexoraProperties.Storage storageConfig;

    public UserSettingsAccountErasure(TableEraser eraser,
                                      ObjectStoragePort storage,
                                      NexoraProperties properties) {
        this.eraser = eraser;
        this.storage = storage;
        this.storageConfig = properties.storage();
    }

    @Override
    public String participantName() {
        return "users";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Set<String> tablesCovered() {
        // privacy_data_request and privacy_deletion_replay are declared even though they are kept, so the
        // coverage audit reports them as considered rather than forgotten. See the class comment.
        return Set.of(
                "users_notification_setting",
                "users_onboarding_state",
                "privacy_data_request",
                "privacy_data_request_part",
                "privacy_deletion_replay");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("users_notification_setting", "user_id", userId);
        removed += eraser.eraseBy("users_onboarding_state", "user_id", userId);

        // Clear the pointers before destroying the objects. If the storage delete then fails, the saga retries
        // and the rows are already honest — they no longer advertise a download. The other order would leave a
        // row naming an object that is gone.
        eraser.clearColumnsBy("privacy_data_request",
                List.of("export_object_key", "export_expires_at"), "user_id", userId);
        // Every part of a multi-part export names an object too (V1047); the rows go with the pointers.
        removed += eraser.eraseByParent("privacy_data_request_part", "request_id",
                "privacy_data_request", "id", "user_id", userId);

        removed += eraseExportArchives(userId);

        return Result.of(removed);
    }

    /**
     * Deletes every export archive under the account's prefix, then verifies the prefix is empty.
     *
     * <p>Skipped entirely when no exports bucket is configured, which is a valid local setup. Silently doing
     * nothing would be wrong, so it logs at {@code WARN}: a deployment that produced archives and then cannot
     * name the bucket to delete them from is a deployment with a leftover.
     */
    private int eraseExportArchives(UUID userId) {
        String bucket = storageConfig.exportsBucket();
        if (bucket == null || bucket.isBlank()) {
            log.warn("No exports bucket configured; export archives for {} were not deleted. If this "
                    + "deployment has ever produced an export, that archive is a leftover.", userId);
            return 0;
        }

        String prefix = userId + "/";
        int deleted = storage.deletePrefix(bucket, prefix);

        List<String> leftover = storage.listPrefix(bucket, prefix, LEFTOVER_SAMPLE);
        if (!leftover.isEmpty()) {
            // Deliberately fatal for this participant. An export archive is a whole account in one file; a
            // completed deletion that left one behind would be the most consequential possible false claim.
            throw new IllegalStateException(
                    "Export archives remain under %s/%s after deletion: %s"
                            .formatted(bucket, prefix, leftover));
        }

        if (deleted > 0) {
            log.info("Deleted {} export archive object(s) for {}", deleted, userId);
        }
        return deleted;
    }
}
