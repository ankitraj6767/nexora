package com.nexora.admin.web;

import com.nexora.admin.domain.DeadLetterQueueService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * The dead-letter queue: events the outbox gave up on. {@code admin:dead-letter:read} to look,
 * {@code admin:dead-letter:resolve} to replay or discard (OPERATIONS_ADMIN, ADMIN, SUPER_ADMIN).
 */
@RestController
@RequestMapping("/api/v1/admin/dead-letters")
public class DeadLetterController {

    private final DeadLetterQueueService deadLetters;

    public DeadLetterController(DeadLetterQueueService deadLetters) {
        this.deadLetters = deadLetters;
    }

    /** @param status UNRESOLVED (default), RESOLVED or ALL */
    @GetMapping
    @RequiresPermission(Permission.ADMIN_DEAD_LETTER_READ)
    public Page<DeadLetterQueueService.Entry> list(
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "eventType", required = false) String eventType,
            @RequestParam(name = "consumer", required = false) String consumer,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return deadLetters.list(CurrentPrincipal.require(), status, eventType, consumer, cursor, limit);
    }

    /** Unresolved count, oldest entry and the per-type/consumer breakdown. */
    @GetMapping("/summary")
    @RequiresPermission(Permission.ADMIN_DEAD_LETTER_READ)
    public DeadLetterQueueService.Queue summary(
            @RequestParam(name = "eventType", required = false) String eventType,
            @RequestParam(name = "consumer", required = false) String consumer) {
        return deadLetters.unresolved(eventType, consumer, 20);
    }

    @GetMapping("/{entryId}")
    @RequiresPermission(Permission.ADMIN_DEAD_LETTER_READ)
    public DeadLetterQueueService.Detail read(@PathVariable UUID entryId) {
        return deadLetters.read(entryId);
    }

    /** Re-runs the event through every handler once its cause is fixed. */
    @PostMapping("/{entryId}/replay")
    @RequiresPermission(value = Permission.ADMIN_DEAD_LETTER_RESOLVE, audited = true)
    public DeadLetterQueueService.Entry replay(@PathVariable UUID entryId, @Valid @RequestBody NoteRequest request) {
        return deadLetters.replay(CurrentPrincipal.require(), entryId, request.note().strip());
    }

    /** Records that the event will not be delivered, and why. */
    @PostMapping("/{entryId}/discard")
    @RequiresPermission(value = Permission.ADMIN_DEAD_LETTER_RESOLVE, audited = true)
    public DeadLetterQueueService.Entry discard(@PathVariable UUID entryId, @Valid @RequestBody NoteRequest request) {
        return deadLetters.discard(CurrentPrincipal.require(), entryId, request.note().strip());
    }

    public record NoteRequest(@NotBlank @Size(min = 3, max = 900) String note) {
    }
}
