package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentStaffListing;
import com.nexora.communities.api.CommunityStaffListing;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.ContentBrowseStore;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import com.nexora.pages.api.PageStaffListing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.posts.api.PostStaffListing;
import com.nexora.shortvideo.api.ShortVideoStaffListing;
import com.nexora.stories.api.StoryStaffListing;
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
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The staff content browser: metadata only, gated like the lookup, moderation facts joined per batch, a bounded
 * scan for moderation-side filters, and one audited list read per page.
 */
@DisplayName("staff content browser")
class ContentBrowseServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID VIEWER = Uuid7.generate();
    private static final String JUSTIFICATION = "Sweeping new posts for the spam wave in ticket 5120.";

    private final PostStaffListing posts = Mockito.mock(PostStaffListing.class);
    private final CommentStaffListing comments = Mockito.mock(CommentStaffListing.class);
    private final ShortVideoStaffListing shortVideos = Mockito.mock(ShortVideoStaffListing.class);
    private final StoryStaffListing stories = Mockito.mock(StoryStaffListing.class);
    private final PageStaffListing pages = Mockito.mock(PageStaffListing.class);
    private final CommunityStaffListing communities = Mockito.mock(CommunityStaffListing.class);
    private final ContentBrowseStore store = Mockito.mock(ContentBrowseStore.class);
    private final SafetyLabelRepository labels = Mockito.mock(SafetyLabelRepository.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
    private final SignedCursor cursors = Mockito.mock(SignedCursor.class);
    private final CaseService.WellbeingOptOutRepositoryPort optOuts =
            Mockito.mock(CaseService.WellbeingOptOutRepositoryPort.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CaseService caseService = new CaseService(Mockito.mock(CaseRepository.class),
            Mockito.mock(ReportRepository.class), Mockito.mock(DecisionRepository.class),
            Mockito.mock(StrikeRepository.class), optOuts, accounts, Mockito.mock(ModerationQueryStore.class), audit,
            clock);

    private final ContentBrowseService service = new ContentBrowseService(posts, comments, shortVideos, stories,
            pages, communities, store, labels, caseService, accounts, audit, cursors, clock);

    @BeforeEach
    void setUp() {
        when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of("GRAPHIC_VIOLENCE"));
        when(cursors.decode(any(), any(), anyString(), anyString())).thenReturn(Optional.empty());
        when(cursors.encode(any())).thenReturn("next-page");
        when(labels.findActiveAmong(anyString(), any())).thenReturn(List.of());
        when(store.liveReportCounts(any(), any(), anyString(), any())).thenReturn(Map.of());
        when(store.newestOpenCases(any(), any(), anyString(), any())).thenReturn(Map.of());
        when(accounts.findAllById(any())).thenReturn(List.of());
    }

    @Nested
    @DisplayName("what a row carries")
    class RowShape {

        @Test
        @DisplayName("no row type, here or on any port, has a field that could carry a body, caption or name")
        void noBodies() {
            List<Class<?>> rowTypes = List.of(ContentBrowseService.ContentRow.class, PostStaffListing.Row.class,
                    CommentStaffListing.Row.class, ShortVideoStaffListing.Row.class, StoryStaffListing.Row.class,
                    PageStaffListing.Row.class, CommunityStaffListing.Row.class);
            for (Class<?> type : rowTypes) {
                assertThat(Arrays.stream(type.getRecordComponents()).map(RecordComponent::getName))
                        .as(type.getName())
                        .noneMatch(ContentBrowseServiceTest::couldCarryContent);
            }
            assertThat(ContentBrowseService.ROW_FIELDS).doesNotContain("body", "textBody", "caption", "name");
        }
    }

    @Nested
    @DisplayName("who may list what")
    class Gate {

        @Test
        @DisplayName("messages are refused as a type, before any port is asked")
        void messagesRefused() {
            assertThatThrownBy(() -> list(moderator(), "MESSAGE", ContentBrowseService.Filter.NONE, null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
            verifyNoInteractions(posts, comments, shortVideos, stories, pages, communities, audit);
        }

        @Test
        @DisplayName("lookup-only types (accounts, media assets) are not browsable")
        void lookupOnlyTypesRejected() {
            for (String type : List.of("USER", "PROFILE", "MEDIA", "nonsense")) {
                assertThatThrownBy(() -> list(moderator(), type, ContentBrowseService.Filter.NONE, null))
                        .as(type)
                        .isInstanceOfSatisfying(NexoraException.class,
                                e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            }
        }

        @Test
        @DisplayName("a page list needs pages:page:read and a community list communities:community:read")
        void perTypePermission() {
            NexoraPrincipal postsOnly = principal(Set.of(Permission.POSTS_POST_READ_CASE));
            for (String type : List.of("PAGE", "COMMUNITY")) {
                assertThatThrownBy(() -> list(postsOnly, type, ContentBrowseService.Filter.NONE, null))
                        .as(type)
                        .isInstanceOfSatisfying(NexoraException.class,
                                e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
            }
            verifyNoInteractions(pages, communities);
        }

        @Test
        @DisplayName("a state outside the type's own set, and an inverted date range, are validation errors")
        void validation() {
            assertThatThrownBy(() -> list(moderator(), "STORY", filter("PUBLISHED", null, null), null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            ContentBrowseService.Filter inverted = new ContentBrowseService.Filter(null, null, null, null, NOW,
                    NOW.minusSeconds(60));
            assertThatThrownBy(() -> list(moderator(), "POST", inverted, null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        }

        @Test
        @DisplayName("every browsable type's states are the owning port's")
        void statesComeFromThePorts() {
            assertThat(ContentBrowseService.statesFor("POST")).isEqualTo(PostStaffListing.STATES);
            assertThat(ContentBrowseService.statesFor("STORY")).contains("EXPIRED", "ARCHIVED");
            assertThat(ContentBrowseService.statesFor("COMMUNITY")).contains("QUARANTINED");
            assertThat(ContentBrowseService.BROWSABLE).containsExactly("POST", "COMMENT", "SHORT_VIDEO", "STORY",
                    "PAGE", "COMMUNITY");
        }
    }

    @Nested
    @DisplayName("a page")
    class Paging {

        @Test
        @DisplayName("passes state, author and dates to the port, fetches one extra row and returns a cursor")
        void unfilteredPage() {
            UUID author = Uuid7.generate();
            List<PostStaffListing.Row> rows = postRows(author, 3);
            when(posts.staffPage(any())).thenReturn(rows);
            when(accounts.findAllById(any())).thenReturn(List.of(account(author, "sam")));

            ContentBrowseService.Filter f = new ContentBrowseService.Filter("published", null, null, author,
                    NOW.minusSeconds(86_400), NOW);
            ContentBrowseService.ContentPage page = list(moderator(), "post", f, 2);

            ArgumentCaptor<PostStaffListing.Query> query = ArgumentCaptor.forClass(PostStaffListing.Query.class);
            verify(posts).staffPage(query.capture());
            assertThat(query.getValue().state()).isEqualTo("PUBLISHED");
            assertThat(query.getValue().authorId()).isEqualTo(author);
            assertThat(query.getValue().since()).isEqualTo(NOW.minusSeconds(86_400));
            assertThat(query.getValue().fetch()).isEqualTo(3);
            assertThat(query.getValue().beforeAt()).isNull();

            assertThat(page.targetType()).isEqualTo("POST");
            assertThat(page.items()).hasSize(2);
            assertThat(page.nextCursor()).isEqualTo("next-page");
            assertThat(page.scanLimited()).isFalse();
            assertThat(page.items()).allSatisfy(row -> assertThat(row.ownerHandle()).isEqualTo("sam"));

            // The cursor is at the last row returned, not the extra one fetched to detect "more".
            ArgumentCaptor<Cursor> cursor = ArgumentCaptor.forClass(Cursor.class);
            verify(cursors).encode(cursor.capture());
            assertThat(cursor.getValue().lastId()).isEqualTo(rows.get(1).postId());
            assertThat(cursor.getValue().endpointId()).isEqualTo(ContentBrowseService.ENDPOINT);
        }

        @Test
        @DisplayName("the last page has no cursor")
        void lastPage() {
            when(posts.staffPage(any())).thenReturn(postRows(Uuid7.generate(), 1));

            ContentBrowseService.ContentPage page = list(moderator(), "POST", ContentBrowseService.Filter.NONE, 5);

            assertThat(page.items()).hasSize(1);
            assertThat(page.nextCursor()).isNull();
            verify(cursors, never()).encode(any());
        }

        @Test
        @DisplayName("joins labels, live reports and the newest open case, with the viewer's exclusions")
        void joinsModerationFacts() {
            List<PostStaffListing.Row> rows = postRows(Uuid7.generate(), 2);
            UUID labelled = rows.get(0).postId();
            UUID caseId = Uuid7.generate();
            when(posts.staffPage(any())).thenReturn(rows);
            when(labels.findActiveAmong(eq("POST"), any())).thenReturn(List.of(new SafetyLabelEntity(
                    Uuid7.generate(), SafetyLabelEntity.ContentType.POST, labelled,
                    SafetyLabelEntity.LabelType.SENSITIVE, "graphic", null, null, NOW)));
            when(store.liveReportCounts(any(), any(), eq("POST"), any())).thenReturn(Map.of(labelled, 4));
            when(store.newestOpenCases(any(), any(), eq("POST"), any()))
                    .thenReturn(Map.of(labelled, new ContentBrowseStore.OpenCase(caseId, "OPEN", 3)));

            ContentBrowseService.ContentPage page = list(moderator(), "POST", ContentBrowseService.Filter.NONE,
                    10);

            ContentBrowseService.ContentRow first = page.items().get(0);
            assertThat(first.labels()).containsExactly("SENSITIVE");
            assertThat(first.reportCount()).isEqualTo(4);
            assertThat(first.openCase()).isEqualTo(new ContentBrowseService.OpenCaseRef(caseId, "OPEN", 3));
            assertThat(first.caseTarget()).isEqualTo(new ContentBrowseService.TargetRef("POST", labelled));
            ContentBrowseService.ContentRow second = page.items().get(1);
            assertThat(second.labels()).isEmpty();
            assertThat(second.reportCount()).isZero();
            assertThat(second.openCase()).isNull();

            @SuppressWarnings("unchecked")
            ArgumentCaptor<Collection<String>> denied = ArgumentCaptor.forClass(Collection.class);
            @SuppressWarnings("unchecked")
            ArgumentCaptor<Collection<String>> excluded = ArgumentCaptor.forClass(Collection.class);
            verify(store).liveReportCounts(denied.capture(), excluded.capture(), eq("POST"), any());
            assertThat(denied.getValue()).contains("MINOR_SAFETY");
            assertThat(excluded.getValue()).contains("GRAPHIC_VIOLENCE");
        }

        @Test
        @DisplayName("a short video's facts and case target are its companion post's")
        void shortVideoUsesCompanionPost() {
            UUID item = Uuid7.generate();
            UUID companion = Uuid7.generate();
            when(shortVideos.staffPage(any())).thenReturn(List.of(new ShortVideoStaffListing.Row(item, companion,
                    Uuid7.generate(), "PUBLIC", 12_000, "ACTIVE", NOW)));

            ContentBrowseService.ContentPage page = list(moderator(), "SHORT_VIDEO",
                    ContentBrowseService.Filter.NONE, 10);

            ContentBrowseService.ContentRow row = page.items().getFirst();
            assertThat(row.targetType()).isEqualTo("SHORT_VIDEO");
            assertThat(row.targetId()).isEqualTo(item);
            assertThat(row.caseTarget()).isEqualTo(new ContentBrowseService.TargetRef("POST", companion));
            verify(store).newestOpenCases(any(), any(), eq("POST"), eq(Set.of(companion)));
            verify(store, never()).newestOpenCases(any(), any(), eq("SHORT_VIDEO"), any());
        }
    }

    @Nested
    @DisplayName("moderation-side filters")
    class ModerationFilters {

        @Test
        @DisplayName("hasOpenCase keeps only rows with an open case and fills the page across batches")
        void hasOpenCaseAcrossBatches() {
            UUID author = Uuid7.generate();
            List<PostStaffListing.Row> first = postRows(author, ContentBrowseService.SCAN_BATCH);
            List<PostStaffListing.Row> second = postRows(author, 10);
            when(posts.staffPage(any())).thenReturn(first).thenReturn(second);
            UUID a = first.get(5).postId();
            UUID b = second.get(3).postId();
            when(store.newestOpenCases(any(), any(), eq("POST"), any())).thenAnswer(inv -> {
                Collection<?> ids = inv.getArgument(3);
                Map<UUID, ContentBrowseStore.OpenCase> out = new java.util.HashMap<>();
                for (UUID id : List.of(a, b)) {
                    if (ids.contains(id)) {
                        out.put(id, new ContentBrowseStore.OpenCase(Uuid7.generate(), "OPEN", 2));
                    }
                }
                return out;
            });

            ContentBrowseService.ContentPage page = list(moderator(), "POST", filter(null, true, null), 25);

            assertThat(page.items()).extracting(ContentBrowseService.ContentRow::targetId).containsExactly(a, b);
            assertThat(page.nextCursor()).isNull();
            assertThat(page.scanLimited()).isFalse();
            assertThat(page.scanned()).isEqualTo(ContentBrowseService.SCAN_BATCH + 10);

            // The second batch resumes after the last row of the first.
            ArgumentCaptor<PostStaffListing.Query> query = ArgumentCaptor.forClass(PostStaffListing.Query.class);
            verify(posts, times(2)).staffPage(query.capture());
            assertThat(query.getAllValues().get(1).beforeId()).isEqualTo(first.getLast().postId());
            assertThat(query.getAllValues().get(1).fetch()).isEqualTo(ContentBrowseService.SCAN_BATCH);
        }

        @Test
        @DisplayName("a rare match stops at the scan budget, short, with a cursor after the last row scanned")
        void scanBudget() {
            List<List<PostStaffListing.Row>> batches = new ArrayList<>();
            for (int i = 0; i < ContentBrowseService.SCAN_BUDGET / ContentBrowseService.SCAN_BATCH; i++) {
                batches.add(postRows(Uuid7.generate(), ContentBrowseService.SCAN_BATCH));
            }
            var stub = when(posts.staffPage(any())).thenReturn(batches.getFirst());
            for (int i = 1; i < batches.size(); i++) {
                stub = stub.thenReturn(batches.get(i));
            }

            ContentBrowseService.ContentPage page = list(moderator(), "POST", filter(null, null, true), 25);

            assertThat(page.items()).isEmpty();
            assertThat(page.scanned()).isEqualTo(ContentBrowseService.SCAN_BUDGET);
            assertThat(page.scanLimited()).isTrue();
            assertThat(page.nextCursor()).isEqualTo("next-page");
            ArgumentCaptor<Cursor> cursor = ArgumentCaptor.forClass(Cursor.class);
            verify(cursors).encode(cursor.capture());
            assertThat(cursor.getValue().lastId()).isEqualTo(batches.getLast().getLast().postId());
            verify(posts, times(batches.size())).staffPage(any());
        }

        @Test
        @DisplayName("labelled=false keeps only rows without an active label")
        void unlabelled() {
            List<PostStaffListing.Row> rows = postRows(Uuid7.generate(), 3);
            when(posts.staffPage(any())).thenReturn(rows);
            when(labels.findActiveAmong(eq("POST"), any())).thenReturn(List.of(new SafetyLabelEntity(
                    Uuid7.generate(), SafetyLabelEntity.ContentType.POST, rows.get(1).postId(),
                    SafetyLabelEntity.LabelType.REMOVED, null, null, null, NOW)));

            ContentBrowseService.ContentPage page = list(moderator(), "POST", filter(null, null, false), 25);

            assertThat(page.items()).extracting(ContentBrowseService.ContentRow::targetId)
                    .containsExactly(rows.get(0).postId(), rows.get(2).postId());
        }
    }

    @Nested
    @DisplayName("the audit row")
    class Audit {

        @Test
        @DisplayName("is a list read with the filters, the counts, the justification and no content ids")
        void auditedAsListRead() {
            UUID author = Uuid7.generate();
            when(comments.staffPage(any())).thenReturn(List.of(new CommentStaffListing.Row(Uuid7.generate(),
                    Uuid7.generate(), author, null, "HELD", NOW)));

            list(moderator(), "comment", new ContentBrowseService.Filter("held", true, null, author, null, null),
                    10);

            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            AuditRecorder.Entry e = entry.getValue();
            assertThat(e.action()).isEqualTo("moderation.content.listed");
            assertThat(e.reason()).isEqualTo(JUSTIFICATION);
            assertThat(e.targetId()).isNull();
            assertThat(e.subjectUserId()).isEqualTo(author);
            assertThat(e.after()).containsEntry("type", "COMMENT").containsEntry("state", "HELD")
                    .containsEntry("hasOpenCase", "true").containsEntry("authorId", author.toString())
                    .containsEntry("page", "first").containsEntry("returned", 0).containsEntry("scanned", 1);
            assertThat(e.fieldsAccessed()).isEqualTo(ContentBrowseService.ROW_FIELDS);
        }
    }

    // ------------------------------------------------------------------ fixtures

    /** Body, text, caption, name, description, media and contact fields. {@code context} is a ref, not text. */
    private static boolean couldCarryContent(String component) {
        String name = component.toLowerCase(java.util.Locale.ROOT);
        return name.equals("text") || name.endsWith("name")
                || Stream.of("body", "caption", "description", "media", "email", "phone", "address")
                        .anyMatch(name::contains);
    }

    private ContentBrowseService.ContentPage list(NexoraPrincipal viewer, String type,
                                                  ContentBrowseService.Filter filter, Integer limit) {
        return service.list(viewer, type, filter, null, limit, JUSTIFICATION);
    }

    private static ContentBrowseService.Filter filter(String state, Boolean hasOpenCase, Boolean labelled) {
        return new ContentBrowseService.Filter(state, hasOpenCase, labelled, null, null, null);
    }

    /** Newest first, one second apart. */
    private static List<PostStaffListing.Row> postRows(UUID author, int n) {
        List<PostStaffListing.Row> rows = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            rows.add(new PostStaffListing.Row(Uuid7.generate(), author, null, null, "TEXT", "PUBLIC", "PUBLISHED",
                    NOW.minusSeconds(i)));
        }
        return rows;
    }

    private static AccountDirectory.Account account(UUID id, String handle) {
        return new AccountDirectory.Account(id, handle, "Sam", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "IN", null, false, false);
    }

    private static NexoraPrincipal moderator() {
        return principal(Set.of(Permission.POSTS_POST_READ_CASE, Permission.PAGES_PAGE_READ,
                Permission.COMMUNITIES_COMMUNITY_READ));
    }

    private static NexoraPrincipal principal(Set<String> permissions) {
        return new NexoraPrincipal(
                VIEWER,
                Uuid7.generate(),
                Set.of(Role.MODERATOR),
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
