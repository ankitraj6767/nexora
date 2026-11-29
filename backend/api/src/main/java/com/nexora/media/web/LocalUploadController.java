package com.nexora.media.web;

import com.nexora.media.infrastructure.UploadTicketRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.storage.LocalFilesystemObjectStorage;
import com.nexora.platform.storage.ObjectStoragePort;
import io.swagger.v3.oas.annotations.Hidden;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Receives upload bytes when the storage provider is the local filesystem.
 *
 * <h2>Why this exists at all</h2>
 * A filesystem cannot be presigned, so {@link LocalFilesystemObjectStorage} hands the client a URL pointing
 * here instead. Without this endpoint that URL would 404, and a URL that 404s is exactly the kind of
 * plausible-looking dead end the brief's §69 forbids — the local provider would look implemented and not be.
 *
 * <h2>Why it is safe to have, and why it must not exist in production</h2>
 * Safe, because it is not a presigned capability: it re-derives authorization from the caller's own session
 * and from the ticket row, so possession of the URL grants nothing. Unacceptable in production, because bytes
 * pass through a request thread — {@code adr/0004}'s entire argument. Two independent guards keep it out:
 * this bean only exists when {@code nexora.storage.provider=local}, and
 * {@code StartupSafetyValidator} refuses to boot a production-like environment with that setting.
 *
 * <p>The body limit is Spring's configured 2 MiB, which is far below the image ceiling. That is deliberate:
 * local development does not need to prove it can absorb a 25 MiB PUT, and a small limit here means a
 * developer who accidentally ships this configuration finds out immediately rather than under load.
 */
// Ticket clients use the returned upload URL; this provider-specific transport is not portable API.
@Hidden
@RestController
@RequestMapping("/api/v1/media/local-upload")
@ConditionalOnProperty(name = "nexora.storage.provider", havingValue = "local")
public class LocalUploadController {

    private static final Logger log = LoggerFactory.getLogger(LocalUploadController.class);

    private final ObjectStoragePort storage;
    private final UploadTicketRepository tickets;
    private final java.time.Clock clock;

    public LocalUploadController(ObjectStoragePort storage, UploadTicketRepository tickets,
                                 java.time.Clock clock) {
        this.storage = storage;
        this.tickets = tickets;
        this.clock = clock;
        log.warn("Local upload endpoint is registered. Bytes will transit the application; this is "
                + "permitted only in local and test environments.");
    }

    /**
     * Accepts the bytes for one authorised key.
     *
     * <p>The key is checked against a ticket owned by the caller. Without that check this would be an
     * arbitrary write into the storage root for any authenticated account, which would be a worse hole than
     * the one the endpoint is standing in for.
     */
    @PutMapping
    @RequiresPermission(Permission.MEDIA_UPLOAD_TICKET_CREATE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void upload(@RequestParam("bucket") String bucket,
                       @RequestParam("key") String key,
                       @RequestBody byte[] bytes) {
        NexoraPrincipal actor = CurrentPrincipal.require();

        boolean authorised = tickets.existsUnexpiredForKeyAndOwner(key, actor.userId(), clock.instant());
        if (!authorised) {
            // 404 rather than 403: the key space is server-generated, so confirming a key exists tells a
            // prober that somebody else holds a ticket for it.
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }

        if (!(storage instanceof LocalFilesystemObjectStorage local)) {
            // Unreachable: the bean is conditional on the same property that selects the implementation.
            // Kept because "unreachable" and "impossible" are different, and this one writes files.
            throw new NexoraException(ErrorCode.NOT_IMPLEMENTED,
                    "Local uploads are not available with this storage provider.");
        }

        local.acceptLocalUpload(bucket, key, bytes);
        log.debug("Accepted {} local bytes for key held by {}", bytes.length, actor.userId());
    }
}
