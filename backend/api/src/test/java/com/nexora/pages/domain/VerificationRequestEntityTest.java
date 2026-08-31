package com.nexora.pages.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link VerificationRequestEntity}: the badge decision, and the one rule the entity owns.
 *
 * <p>This class exists because the HTTP half of the decision cannot be reached from the smoke suites.
 * {@code pages:verification:decide:any} is held only by {@code TRUST_SAFETY_ADMIN} and {@code SUPER_ADMIN}, and both
 * require a WebAuthn-class factor — a signature a shell script cannot produce. {@code scripts/smoke-pages.sh}
 * asserts that refusal and stops there, so the decision's invariants are asserted here instead of nowhere.
 *
 * <h2>What the entity does and does not guard</h2>
 * It refuses a rejection without a reason and refuses {@code PENDING} as an outcome. It does <em>not</em> refuse a
 * second decision on an already-decided request: that check lives in {@link PageService}, which is also where the
 * {@code 409} comes from, because refusing here would mean the service could not correct a mis-keyed note without a
 * new row. The test asserts that division rather than pretending the entity is the guard, so a later reader does
 * not remove the service check believing it is redundant.
 */
@DisplayName("VerificationRequestEntity")
class VerificationRequestEntityTest {

    private static final Instant NOW = Instant.parse("2026-08-31T10:15:30Z");

    private static VerificationRequestEntity pending() {
        return VerificationRequestEntity.open(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "[\"https://example.test/press\"]", NOW);
    }

    @Nested
    @DisplayName("opening")
    class Opening {

        @Test
        @DisplayName("a fresh request is PENDING and undecided")
        void freshRequestIsPending() {
            VerificationRequestEntity request = pending();

            assertThat(request.isPending()).isTrue();
            assertThat(request.getState()).isEqualTo(VerificationRequestEntity.State.PENDING);
            assertThat(request.getDecidedBy()).isNull();
            assertThat(request.getDecidedAt()).isNull();
            assertThat(request.getDecisionNote()).isNull();
            assertThat(request.getCreatedAt()).isEqualTo(NOW);
        }

        @Test
        @DisplayName("absent evidence becomes an empty array, never null")
        void absentEvidenceIsAnEmptyArray() {
            // The column is jsonb and the reader deserialises it unconditionally. A null here would be a
            // NullPointerException on the staff queue — the one surface that has to render every row.
            UUID id = UUID.randomUUID();
            UUID page = UUID.randomUUID();
            UUID actor = UUID.randomUUID();

            assertThat(VerificationRequestEntity.open(id, page, actor, null, NOW).getEvidenceRefs())
                    .isEqualTo("[]");
            assertThat(VerificationRequestEntity.open(id, page, actor, "   ", NOW).getEvidenceRefs())
                    .isEqualTo("[]");
        }
    }

    @Nested
    @DisplayName("deciding")
    class Deciding {

        @Test
        @DisplayName("an approval needs no note")
        void approvalNeedsNoNote() {
            VerificationRequestEntity request = pending();
            UUID staff = UUID.randomUUID();

            request.decide(VerificationRequestEntity.State.APPROVED, staff, null, NOW);

            assertThat(request.getState()).isEqualTo(VerificationRequestEntity.State.APPROVED);
            assertThat(request.isPending()).isFalse();
            assertThat(request.getDecidedBy()).isEqualTo(staff);
            assertThat(request.getDecidedAt()).isEqualTo(NOW);
        }

        @Test
        @DisplayName("a rejection without a reason is refused")
        void rejectionNeedsAReason() {
            // A rejection the requester cannot act on means they resubmit, and the queue grows. The asymmetry with
            // approval is the point: an approval needs no explanation, a refusal does.
            VerificationRequestEntity request = pending();

            assertThatThrownBy(() -> request.decide(
                    VerificationRequestEntity.State.REJECTED, UUID.randomUUID(), null, NOW))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("reason");

            assertThatThrownBy(() -> request.decide(
                    VerificationRequestEntity.State.REJECTED, UUID.randomUUID(), "   ", NOW))
                    .isInstanceOf(IllegalArgumentException.class);

            assertThat(request.isPending())
                    .as("a refused decision must leave the request claimable by the next reviewer")
                    .isTrue();
        }

        @Test
        @DisplayName("a rejection with a reason is recorded")
        void rejectionWithAReasonIsRecorded() {
            VerificationRequestEntity request = pending();

            request.decide(VerificationRequestEntity.State.REJECTED, UUID.randomUUID(),
                    "The press link does not name this organisation.", NOW);

            assertThat(request.getState()).isEqualTo(VerificationRequestEntity.State.REJECTED);
            assertThat(request.getDecisionNote()).contains("does not name");
        }

        @Test
        @DisplayName("PENDING is not an outcome")
        void pendingIsNotAnOutcome() {
            // Reopening by re-deciding would leave decidedBy and decidedAt set on a PENDING row, which is a state
            // the queue query cannot express and the audit trail would misreport.
            VerificationRequestEntity request = pending();

            assertThatThrownBy(() -> request.decide(
                    VerificationRequestEntity.State.PENDING, UUID.randomUUID(), "note", NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("the entity does not guard against a second decision — PageService does")
        void secondDecisionIsNotGuardedHere() {
            // Asserted deliberately. If this ever starts throwing, the 409 in PageService is no longer the only
            // path and the two refusals will disagree about which status code a client sees.
            VerificationRequestEntity request = pending();
            UUID first = UUID.randomUUID();
            UUID second = UUID.randomUUID();

            request.decide(VerificationRequestEntity.State.APPROVED, first, "first", NOW);
            request.decide(VerificationRequestEntity.State.REJECTED, second, "second",
                    NOW.plusSeconds(60));

            assertThat(request.getState()).isEqualTo(VerificationRequestEntity.State.REJECTED);
            assertThat(request.getDecidedBy()).isEqualTo(second);
        }
    }
}
