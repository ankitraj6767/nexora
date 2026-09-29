package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Reviewer notes on a case: short, attributed, append-only working notes visible to anybody who can read the case.
 *
 * <h2>Append-only, and the database says so too</h2>
 * There is no edit and no delete. A note records what a reviewer knew and said at the time, and a decision's
 * reasoning that could be rewritten after the decision is not a record of it; a correction is a new note. V1066
 * makes {@code moderation_case_note} {@code INSERT_ONLY} for the application role and puts an always-raising
 * {@code BEFORE UPDATE} trigger on it, so this is not a rule this class merely follows.
 *
 * <h2>Who sees them</h2>
 * Exactly the people who can read the case: {@link CaseService#readable} is the gate for both routes, so a queue
 * the reviewer's roles do not admit is a {@code 403} and an opted-out category a {@code 404}, exactly as for the case
 * itself. Never the subject and never a reporter — no product surface reads this table. The author is shown (by id,
 * with their handle), because an unattributed note cannot be asked about; unlike the decision list's decider, this is
 * not a search across colleagues' work, it is the conversation on one case the reader is already looking at.
 *
 * <h2>Audited</h2>
 * Adding a note writes an audit row with the case, its subject and the note's length — not its text, which lives on
 * the note row where the case read can reach it and the audit search cannot. Reading the notes writes a list-read
 * row, as every staff list here does.
 */
@Service
public class CaseNoteService {

    static final String ENDPOINT = "moderation.case.notes";

    /** {@code moderation_case_note.body} is {@code varchar(1000)}. */
    public static final int BODY_MAX = 1000;
    /** Short enough for "Seen." to be refused: a note nobody can act on is noise in the thread. */
    public static final int BODY_MIN = 3;

    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 100;

    private final CaseService caseService;
    private final ModerationQueryStore store;
    private final AccountDirectory accounts;
    private final SignedCursor cursors;
    private final AuditRecorder audit;
    private final Clock clock;

    public CaseNoteService(CaseService caseService, ModerationQueryStore store, AccountDirectory accounts,
                           SignedCursor cursors, AuditRecorder audit, Clock clock) {
        this.caseService = caseService;
        this.store = store;
        this.accounts = accounts;
        this.cursors = cursors;
        this.audit = audit;
        this.clock = clock;
    }

    /** One case's notes, oldest first. */
    @Transactional
    public Page<NoteView> list(NexoraPrincipal viewer, UUID caseId, String cursor, Integer limit) {
        CaseEntity moderationCase = caseService.readable(viewer, caseId);
        int capped = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);

        String filter = SignedCursor.filterHash(caseId, capped);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        List<ModerationQueryStore.NoteRow> rows = store.notesPage(caseId,
                decoded.map(c -> CursorKeys.instant(CursorKeys.split(c.sortKey(), 1)[0])).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);

        boolean more = rows.size() > capped;
        List<ModerationQueryStore.NoteRow> items = more ? rows.subList(0, capped) : rows;
        String next = null;
        if (more && !items.isEmpty()) {
            ModerationQueryStore.NoteRow last = items.getLast();
            next = cursors.encode(new Cursor(CursorKeys.join(last.createdAt().toString()), last.id(),
                    viewer.userId(), ENDPOINT, filter, clock.instant()));
        }

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("caseId", caseId.toString());
        after.put("page", decoded.isPresent() ? "next" : "first");
        after.put("returned", items.size());
        audit.record(AuditRecorder.Entry.write(viewer, "moderation.case.notes.listed", "MODERATION_CASE", caseId,
                moderationCase.getSubjectUserId(), null, Map.of(), after));

        Map<UUID, String> handles = handlesOf(items.stream().map(ModerationQueryStore.NoteRow::authorId).toList());
        return Page.of(items.stream().map(row -> view(row, viewer, handles)).toList(), next);
    }

    /**
     * Appends a note.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for an empty, too-short or too-long body; the case read's
     *         refusals otherwise
     */
    @Transactional
    public NoteView add(NexoraPrincipal author, UUID caseId, String rawBody) {
        String body = normalise(rawBody);
        CaseEntity moderationCase = caseService.readable(author, caseId);
        Instant now = clock.instant();
        UUID id = Uuid7.generate();
        store.insertNote(id, caseId, author.userId(), "COMMENT", body, null, null, now);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("noteId", id.toString());
        after.put("kind", "COMMENT");
        after.put("length", body.length());
        audit.record(AuditRecorder.Entry.write(author, "moderation.case.note_added", "MODERATION_CASE", caseId,
                moderationCase.getSubjectUserId(), null, Map.of(), after));

        Map<UUID, String> handles = handlesOf(List.of(author.userId()));
        return view(new ModerationQueryStore.NoteRow(id, author.userId(), "COMMENT", body, null, null, now),
                author, handles);
    }

    /**
     * The body as stored: surrounding whitespace stripped, internal line breaks kept.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} on the {@code body} field
     */
    static String normalise(String raw) {
        String body = raw == null ? "" : raw.strip();
        if (body.isEmpty()) {
            throw NexoraException.validation("body", "REQUIRED", "Write the note.");
        }
        if (body.length() < BODY_MIN) {
            throw NexoraException.validation("body", "TOO_SHORT",
                    "A note needs at least " + BODY_MIN + " characters.");
        }
        if (body.length() > BODY_MAX) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "A note can be at most " + BODY_MAX + " characters.");
        }
        return body;
    }

    private Map<UUID, String> handlesOf(List<UUID> authorIds) {
        if (authorIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, String> out = new HashMap<>();
        accounts.findAllById(authorIds.stream().distinct().toList())
                .forEach(account -> out.put(account.userId(), account.handle()));
        return out;
    }

    private static NoteView view(ModerationQueryStore.NoteRow row, NexoraPrincipal viewer,
                                 Map<UUID, String> handles) {
        return new NoteView(row.id(), row.authorId(), handles.get(row.authorId()),
                viewer.userId().equals(row.authorId()), row.kind(), row.body(), row.fromQueue(), row.toQueue(),
                row.createdAt());
    }

    /**
     * One note.
     *
     * @param kind      {@code COMMENT} (a reviewer's note or a staff-raised case's reason) or {@code ESCALATION}
     * @param fromQueue for an escalation, where the case was; null otherwise
     */
    public record NoteView(UUID noteId, UUID authorId, String authorHandle, boolean byYou, String kind, String body,
                           String fromQueue, String toQueue, Instant createdAt) {
        /** Never prints the body: it is staff prose about a user. */
        @Override
        public String toString() {
            return "NoteView[%s, kind=%s]".formatted(noteId, kind);
        }
    }
}
