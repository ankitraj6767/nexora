package com.nexora.moderation.web;

import com.nexora.moderation.domain.CaseMessageService;
import com.nexora.moderation.domain.CaseNoteService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * Per-case reads and writes beyond the decision itself: reviewer notes, and the reported private messages.
 *
 * <h2>Two very different sensitivities, one gate underneath</h2>
 * Both go through {@code CaseService.readable}, so a case the caller cannot read (queue role, wellbeing opt-out) is
 * refused identically on every surface. Notes then need only the case read to list and {@code moderation:case:comment}
 * to add. The messages route is the strictest read in the console: {@code moderation:message:read:case} (never held
 * by {@code SUPER_ADMIN}), a justification, a fifteen-minute step-up, and the case-bound guards in
 * {@link CaseMessageService}. Its response is {@code Cache-Control: no-store}: private messages must not sit in any
 * cache between the API and the console.
 */
@RestController
@RequestMapping("/api/v1/moderation/cases/{caseId}")
public class ModerationCaseWorkController {

    private final CaseNoteService notes;
    private final CaseMessageService messages;

    public ModerationCaseWorkController(CaseNoteService notes, CaseMessageService messages) {
        this.notes = notes;
        this.messages = messages;
    }

    /** The case's notes, oldest first, cursor-paged. Audited as a list read. */
    @GetMapping("/notes")
    @RequiresPermission(value = Permission.MODERATION_CASE_READ, audited = true)
    public Page<CaseNoteService.NoteView> notes(@PathVariable UUID caseId,
                                                @RequestParam(name = "cursor", required = false) String cursor,
                                                @RequestParam(name = "limit", required = false) Integer limit) {
        return notes.list(CurrentPrincipal.require(), caseId, cursor, limit);
    }

    /** Appends a note. Append-only: there is no edit or delete, and a correction is a new note. */
    @PostMapping("/notes")
    @RequiresPermission(value = Permission.MODERATION_CASE_COMMENT, audited = true)
    public ResponseEntity<CaseNoteService.NoteView> addNote(@PathVariable UUID caseId,
                                                           @Valid @RequestBody NoteRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(notes.add(CurrentPrincipal.require(), caseId, request.body()));
    }

    /**
     * The reported message and at most {@code nexora.moderation.message-context-window} messages around it (default
     * 5), for the reviewer holding a case opened from a participant's report of a message. Never messages sent after
     * the report. Any other case is a {@code 403}.
     */
    @GetMapping("/messages")
    @RequiresPermission(value = Permission.MODERATION_MESSAGE_READ_CASE, requiresJustification = true,
            stepUpMinutes = 15, audited = true)
    public ResponseEntity<CaseMessageService.CaseMessages> messages(
            @PathVariable UUID caseId,
            @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String justification) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(messages.read(CurrentPrincipal.require(), caseId, justification));
    }

    /** @param body the note, 3–1000 characters; line breaks kept */
    public record NoteRequest(@NotBlank @Size(min = CaseNoteService.BODY_MIN, max = CaseNoteService.BODY_MAX)
                              String body) {
        /** Never prints the body: it is staff prose about a user. */
        @Override
        public String toString() {
            return "NoteRequest[length=%d]".formatted(body == null ? 0 : body.length());
        }
    }
}
