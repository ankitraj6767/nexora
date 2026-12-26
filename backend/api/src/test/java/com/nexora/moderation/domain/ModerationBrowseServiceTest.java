package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.lang.reflect.RecordComponent;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The staff browse surfaces: what they withhold, whom they refuse, and that each read is audited.
 */
@DisplayName("moderation browse surfaces")
class ModerationBrowseServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID COLLEAGUE = Uuid7.generate();
    private static final String JUSTIFICATION = "Checking the post named in ticket 4411 before escalation.";

    private final ModerationQueryStore store = Mockito.mock(ModerationQueryStore.class);
    private final CaseRepository cases = Mockito.mock(CaseRepository.class);
    private final SafetyLabelRepository labels = Mockito.mock(SafetyLabelRepository.class);
    private final StaffTargetResolver targets = Mockito.mock(StaffTargetResolver.class);
    private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
    private final SignedCursor cursors = Mockito.mock(SignedCursor.class);
    private final CaseService.WellbeingOptOutRepositoryPort optOuts =
            Mockito.mock(CaseService.WellbeingOptOutRepositoryPort.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CaseService caseService = new CaseService(cases, Mockito.mock(ReportRepository.class),
            Mockito.mock(DecisionRepository.class), Mockito.mock(StrikeRepository.class), optOuts,
            Mockito.mock(AccountDirectory.class), store, audit, clock);

    private final ModerationBrowseService service = new ModerationBrowseService(store, cases, caseService, labels,
            targets, audit, cursors, clock);

    @BeforeEach
    void setUp() {
        when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of("GRAPHIC_VIOLENCE"));
        when(cursors.decode(any(), any(), anyString(), anyString())).thenReturn(Optional.empty());
        when(cursors.encode(any())).thenReturn("next-page");
        when(cases.findAllById(any())).thenReturn(List.of());
        when(store.cases(any(), any(), any(), any(), any(), anyInt())).thenReturn(List.of());
        when(labels.findActive(anyString(), any())).thenReturn(Optional.empty());
    }

    @Nested
    @DisplayName("the report browser")
    class Reports {

        @Test
        @DisplayName("has no field that could carry the reporter's identity or words")
        void viewCarriesNoReporter() {
            List<String> components = Arrays.stream(ModerationBrowseService.ReportView.class.getRecordComponents())
                    .map(RecordComponent::getName).toList();
            assertThat(components).noneMatch(name -> name.toLowerCase().contains("reporter"));
            assertThat(components).doesNotContain("detail");
            assertThat(Arrays.stream(ModerationQueryStore.ReportRow.class.getRecordComponents())
                    .map(RecordComponent::getName)).noneMatch(name -> name.toLowerCase().contains("reporter"));
        }

        @Test
        @DisplayName("applies the viewer's queue denials and wellbeing opt-outs in the query")
        void exclusionsReachTheQuery() {
            when(store.reports(any(), any(), any(), any(), any(), anyInt())).thenReturn(List.of());

            service.reports(moderator(), null, null, null, null, null);

            @SuppressWarnings("unchecked")
            ArgumentCaptor<Collection<String>> denied = ArgumentCaptor.forClass(Collection.class);
            @SuppressWarnings("unchecked")
            ArgumentCaptor<Collection<String>> excluded = ArgumentCaptor.forClass(Collection.class);
            verify(store).reports(denied.capture(), excluded.capture(), any(), any(), any(), anyInt());
            assertThat(denied.getValue()).contains("MINOR_SAFETY", "SEV_CRITICAL", "LEGAL_ORDERS");
            assertThat(excluded.getValue()).contains("GRAPHIC_VIOLENCE");
        }

        @Test
        @DisplayName("maps a withdrawn report to WITHDRAWN and pages by cursor")
        void pagesAndMapsStatus() {
            List<ModerationQueryStore.ReportRow> rows = new ArrayList<>();
            for (int i = 0; i < 3; i++) {
                rows.add(new ModerationQueryStore.ReportRow(Uuid7.generate(), "SPAM", "POST", Uuid7.generate(),
                        Uuid7.generate(), Uuid7.generate(), i == 0 ? NOW : null, NOW.minusSeconds(i), "OPEN"));
            }
            when(store.reports(any(), any(), any(), any(), any(), anyInt())).thenReturn(rows);

            Page<ModerationBrowseService.ReportView> page = service.reports(moderator(), null, null, null, null, 2);

            assertThat(page.items()).hasSize(2);
            assertThat(page.nextCursor()).isEqualTo("next-page");
            assertThat(page.items().get(0).status()).isEqualTo("WITHDRAWN");
            assertThat(page.items().get(0).caseStatus()).isEqualTo("OPEN");
            assertThat(page.items().get(1).status()).isEqualTo("OPEN");
        }

        @Test
        @DisplayName("audits the read with its filters")
        void isAudited() {
            when(store.reports(any(), any(), any(), any(), any(), anyInt())).thenReturn(List.of());

            service.reports(moderator(), "withdrawn", "spam", "post", null, null);

            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            assertThat(entry.getValue().action()).isEqualTo("moderation.reports.listed");
            assertThat(entry.getValue().after()).containsEntry("status", "WITHDRAWN")
                    .containsEntry("reason", "SPAM").containsEntry("targetType", "POST");
        }

        @Test
        @DisplayName("refuses an unknown status")
        void unknownStatus() {
            assertThatThrownBy(() -> service.reports(moderator(), "PENDING", null, null, null, null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        }
    }

    @Nested
    @DisplayName("the decision list")
    class Decisions {

        @Test
        @DisplayName("refuses filtering by a colleague without audit:log:search")
        void colleagueFilterNeedsAuditSearch() {
            assertThatThrownBy(() -> service.decisions(moderator(), null, COLLEAGUE, null, null, null, null, null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
            verify(store, never()).decisions(any(), any(), any(), any(), any(), anyInt());
        }

        @Test
        @DisplayName("lets a reviewer filter by their own decisions")
        void ownFilterIsAllowed() {
            when(store.decisions(any(), any(), any(), any(), any(), anyInt())).thenReturn(List.of());

            service.decisions(moderator(), null, VIEWER, null, null, null, null, null);

            ArgumentCaptor<ModerationQueryStore.DecisionFilter> filter =
                    ArgumentCaptor.forClass(ModerationQueryStore.DecisionFilter.class);
            verify(store).decisions(any(), any(), filter.capture(), any(), any(), anyInt());
            assertThat(filter.getValue().decidedBy()).isEqualTo(VIEWER);
        }

        @Test
        @DisplayName("withholds who decided unless it was the viewer or they hold audit:log:search")
        void decidedByIsGated() {
            when(store.decisions(any(), any(), any(), any(), any(), anyInt())).thenReturn(List.of(
                    decision(COLLEAGUE), decision(VIEWER)));

            List<ModerationBrowseService.DecisionView> asModerator =
                    service.decisions(moderator(), null, null, null, null, null, null, null).items();
            assertThat(asModerator.get(0).decidedBy()).isNull();
            assertThat(asModerator.get(0).decidedByYou()).isFalse();
            assertThat(asModerator.get(1).decidedBy()).isEqualTo(VIEWER);
            assertThat(asModerator.get(1).decidedByYou()).isTrue();

            List<ModerationBrowseService.DecisionView> asSenior =
                    service.decisions(senior(), null, null, null, null, null, null, null).items();
            assertThat(asSenior.get(0).decidedBy()).isEqualTo(COLLEAGUE);
        }

        @Test
        @DisplayName("carries the appeal state and whether a second approver is needed")
        void appealAndConfirmation() {
            ModerationQueryStore.DecisionRow banned = new ModerationQueryStore.DecisionRow(Uuid7.generate(),
                    Uuid7.generate(), "PERMANENT_BAN", Uuid7.generate(), COLLEAGUE, "violence.threats", 1,
                    "VIOLENT_THREAT", NOW, null, null, null, Uuid7.generate(), "RECEIVED", null);
            when(store.decisions(any(), any(), any(), any(), any(), anyInt())).thenReturn(List.of(banned));

            ModerationBrowseService.DecisionView view =
                    service.decisions(moderator(), null, null, null, null, null, null, null).items().getFirst();

            assertThat(view.requiresConfirmation()).isTrue();
            assertThat(view.confirmed()).isFalse();
            assertThat(view.appeal()).isNotNull();
            assertThat(view.appeal().status()).isEqualTo("RECEIVED");
        }

        @Test
        @DisplayName("refuses until before since, and an unknown action")
        void validates() {
            assertThatThrownBy(() -> service.decisions(moderator(), null, null, null, NOW, NOW.minusSeconds(1),
                    null, null)).isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> service.decisions(moderator(), "DELETE_EVERYTHING", null, null, null, null,
                    null, null)).isInstanceOf(NexoraException.class);
        }
    }

    @Nested
    @DisplayName("cases by target")
    class Cases {

        @Test
        @DisplayName("needs a target type with a target id, and normalises USER to PROFILE")
        void targetParameters() {
            assertThatThrownBy(() -> service.cases(moderator(), null, Uuid7.generate(), null, null, null, null,
                    null)).isInstanceOf(NexoraException.class);

            UUID userId = Uuid7.generate();
            service.cases(moderator(), "user", userId, null, null, null, null, null);
            ArgumentCaptor<ModerationQueryStore.CaseFilter> filter =
                    ArgumentCaptor.forClass(ModerationQueryStore.CaseFilter.class);
            verify(store).cases(any(), any(), filter.capture(), any(), any(), anyInt());
            assertThat(filter.getValue().targetType()).isEqualTo("PROFILE");
            assertThat(filter.getValue().targetId()).isEqualTo(userId);
        }
    }

    @Nested
    @DisplayName("the content lookup")
    class Content {

        @Test
        @DisplayName("refuses a message outright, without resolving it")
        void messagesAreRefused() {
            assertThatThrownBy(() -> service.content(moderator(), "MESSAGE", Uuid7.generate(), JUSTIFICATION))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
            verify(targets, never()).resolve(any(), any());
            verify(audit, never()).record(any());
        }

        @Test
        @DisplayName("needs the type's own staff read for a page")
        void pageNeedsPageRead() {
            NexoraPrincipal noPageRead = principal(Role.MODERATOR, Set.of(Permission.POSTS_POST_READ_CASE));

            assertThatThrownBy(() -> service.content(noPageRead, "PAGE", Uuid7.generate(), JUSTIFICATION))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
        }

        @Test
        @DisplayName("returns the snapshot and audits the target, owner, fields and justification")
        void returnsAndAudits() {
            UUID postId = Uuid7.generate();
            UUID author = Uuid7.generate();
            when(targets.resolve("POST", postId)).thenReturn(Optional.of(new StaffTargetResolver.Resolved(
                    "POST", postId, author, "the snapshot", List.of("body", "mediaAssetIds"))));

            ModerationBrowseService.ContentSnapshot snapshot =
                    service.content(moderator(), "post", postId, JUSTIFICATION);

            assertThat(snapshot.content()).isEqualTo("the snapshot");
            assertThat(snapshot.ownerId()).isEqualTo(author);
            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            assertThat(entry.getValue().action()).isEqualTo("moderation.content.read");
            assertThat(entry.getValue().targetType()).isEqualTo("POST");
            assertThat(entry.getValue().targetId()).isEqualTo(postId);
            assertThat(entry.getValue().subjectUserId()).isEqualTo(author);
            assertThat(entry.getValue().reason()).isEqualTo(JUSTIFICATION);
            assertThat(entry.getValue().fieldsAccessed()).containsExactly("body", "mediaAssetIds");
            verify(store).cases(any(), any(), eq(ModerationQueryStore.CaseFilter.forTarget("POST", postId,
                    ModerationQueryStore.OPEN_STATUSES)), any(), any(), anyInt());
        }

        @Test
        @DisplayName("is a 404 when nothing exists at the id")
        void unknown() {
            when(targets.resolve(any(), any())).thenReturn(Optional.empty());

            assertThatThrownBy(() -> service.content(moderator(), "COMMENT", Uuid7.generate(), JUSTIFICATION))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
        }
    }

    @Test
    @DisplayName("queue denials follow roles, not rank")
    void queueDenials() {
        assertThat(CaseService.queuesDeniedTo(moderator()))
                .contains("SEV_CRITICAL", "MINOR_SAFETY", "IP_LEGAL", "QUALITY_SAMPLE", "LEGAL_ORDERS");
        assertThat(CaseService.queuesDeniedTo(senior()))
                .contains("LEGAL_ORDERS").doesNotContain("SEV_CRITICAL", "MINOR_SAFETY");
        assertThat(CaseService.queuesDeniedTo(principal(Role.TRUST_SAFETY_ADMIN, Set.of())))
                .containsExactly("__NONE__");
    }

    // ------------------------------------------------------------------ fixtures

    private static ModerationQueryStore.DecisionRow decision(UUID decidedBy) {
        return new ModerationQueryStore.DecisionRow(Uuid7.generate(), Uuid7.generate(), "WARNING",
                Uuid7.generate(), decidedBy, "harassment.targeted-abuse", 1, "HARASSMENT_OR_BULLYING", NOW, null,
                null, null, null, null, null);
    }

    private static NexoraPrincipal moderator() {
        return principal(Role.MODERATOR, Set.of(Permission.MODERATION_CASE_READ, Permission.POSTS_POST_READ_CASE,
                Permission.REPORTS_REPORT_READ_ANY, Permission.PAGES_PAGE_READ));
    }

    private static NexoraPrincipal senior() {
        return principal(Role.SENIOR_MODERATOR, Set.of(Permission.MODERATION_CASE_READ,
                Permission.AUDIT_LOG_SEARCH));
    }

    private static NexoraPrincipal principal(Role role, Set<String> permissions) {
        return new NexoraPrincipal(
                VIEWER,
                Uuid7.generate(),
                Set.of(role),
                permissions,
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"),
                null,
                null,
                "en", null);
    }
}
