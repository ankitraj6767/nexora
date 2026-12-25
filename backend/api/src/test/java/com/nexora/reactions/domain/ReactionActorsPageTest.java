package com.nexora.reactions.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.infrastructure.ReactionCounterStore;
import com.nexora.reactions.infrastructure.ReactionRepository;
import com.nexora.reactions.infrastructure.ReactionTypeRepository;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code GET /reactions/{type}/{id}/actors/page}: keyset pages, the same gate as {@code /actors}.
 */
@DisplayName("reaction actors, paged")
class ReactionActorsPageTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");

    private final ReactionRepository reactions = Mockito.mock(ReactionRepository.class, Mockito.CALLS_REAL_METHODS);
    private final ReactableTarget posts = Mockito.mock(ReactableTarget.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final ReactionService service;
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final UUID post = Uuid7.generate();
    private final NexoraPrincipal viewer = new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(),
            Set.of(), NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");

    ReactionActorsPageTest() {
        when(posts.targetType()).thenReturn(ReactionTarget.POST);
        service = new ReactionService(reactions, Mockito.mock(ReactionCounterStore.class),
                Mockito.mock(ReactionTypeRepository.class), Mockito.mock(RateLimiter.class),
                Mockito.mock(DomainEventPublisher.class), clock, List.of(posts),
                new SignedCursor(PropertiesFixture.defaults(), clock), PropertiesFixture.defaults(), privacy);
        when(privacy.canViewProfileBatch(eq(viewer), any())).thenAnswer(call -> {
            java.util.Collection<UUID> ids = call.getArgument(1);
            return ids.stream().collect(java.util.stream.Collectors.toMap(id -> id,
                    id -> PrivacyDecision.allow()));
        });
    }

    private ReactionEntity row(Instant at, String type) {
        return new ReactionEntity(Uuid7.generate(), ReactionTarget.POST, post, Uuid7.generate(), type, at);
    }

    @Test
    @DisplayName("pages newest first with a signed cursor that resumes strictly after the last row, at µs precision")
    void pagesByKeyset() {
        when(posts.resolveForActor(viewer, post)).thenReturn(Optional.of(new ReactableTarget.Resolved(post, null)));
        Instant t = NOW.minusSeconds(10).plusNanos(123_456_000);
        ReactionEntity a = row(t.plusSeconds(3), "LIKE");
        ReactionEntity b = row(t.plusSeconds(2), "LOVE");
        ReactionEntity c = row(t, "LIKE");
        Mockito.doReturn(List.of(a, b, c)).when(reactions).findActorsFirstPage("POST", post, 50);
        Mockito.doReturn(7L).when(reactions).countForTarget("POST", post);

        Page<ReactionService.ReactionActor> first = service.actorsPage(viewer, ReactionTarget.POST, post, null, null, 2);

        assertThat(first.items()).extracting(ReactionService.ReactionActor::userId)
                .containsExactly(a.getActorId(), b.getActorId());
        assertThat(first.items().get(1).reactionType()).isEqualTo("LOVE");
        assertThat(first.items().get(1).reactedAt()).isEqualTo(b.getCreatedAt());
        assertThat(first.totalCount()).isNull();
        verify(reactions, never()).countForTarget(any(), any());
        assertThat(first.nextCursor()).isNotBlank();

        Mockito.doReturn(List.of(c)).when(reactions)
                .findActorsPageBefore(eq("POST"), eq(post), any(), any(), anyInt());
        Page<ReactionService.ReactionActor> second =
                service.actorsPage(viewer, ReactionTarget.POST, post, null, first.nextCursor(), 2);

        verify(reactions).findActorsPageBefore("POST", post, b.getCreatedAt(), b.getActorId(), 50);
        assertThat(second.items()).extracting(ReactionService.ReactionActor::userId).containsExactly(c.getActorId());
        assertThat(second.nextCursor()).isNull();
        assertThat(second.totalCount()).isNull();
    }

    @Test
    @DisplayName("a type filter uses the filtered queries, and a cursor from another filter is refused")
    void typeFilter() {
        when(posts.resolveForActor(viewer, post)).thenReturn(Optional.of(new ReactableTarget.Resolved(post, null)));
        ReactionEntity a = row(NOW.minusSeconds(2), "LIKE");
        ReactionEntity b = row(NOW.minusSeconds(3), "LIKE");
        Mockito.doReturn(List.of(a, b)).when(reactions).findActorsFirstPageOfType("POST", post, "LIKE", 50);
        Mockito.doReturn(2L).when(reactions).countForTargetAndType("POST", post, "LIKE");

        Page<ReactionService.ReactionActor> page =
                service.actorsPage(viewer, ReactionTarget.POST, post, "LIKE", null, 1);

        assertThat(page.totalCount()).isNull();
        verify(reactions, never()).countForTargetAndType(any(), any(), any());
        assertThatThrownBy(() -> service.actorsPage(viewer, ReactionTarget.POST, post, "LOVE", page.nextCursor(), 1))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
    }

    @Test
    @DisplayName("the target gate is the same as /actors: a target the viewer cannot see is its 404, nothing read")
    void sameGate() {
        when(posts.resolveForActor(viewer, post)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.actorsPage(viewer, ReactionTarget.POST, post, null, null, 10))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
        verify(reactions, never()).findActorsFirstPage(any(), any(), anyInt());
    }
    @Test
    void blockedPrivateAndMissingActorsAreNeverSerializedOrUsedAsCursorBoundaries() {
        when(posts.resolveForActor(viewer, post)).thenReturn(Optional.of(new ReactableTarget.Resolved(post, null)));
        ReactionEntity hidden = row(NOW.minusSeconds(1), "LOVE");
        ReactionEntity a = row(NOW.minusSeconds(2), "LIKE");
        ReactionEntity missing = row(NOW.minusSeconds(3), "LOVE");
        ReactionEntity b = row(NOW.minusSeconds(4), "LIKE");
        when(reactions.findActorsFirstPage("POST", post, 50)).thenReturn(List.of(hidden, a, missing, b));
        when(privacy.canViewProfileBatch(eq(viewer), any())).thenReturn(java.util.Map.of(
                hidden.getActorId(), PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.BLOCK, "blocked"),
                a.getActorId(), PrivacyDecision.allow(),
                b.getActorId(), PrivacyDecision.allow()));
        Page<ReactionService.ReactionActor> first =
                service.actorsPage(viewer, ReactionTarget.POST, post, null, null, 1);
        assertThat(first.items()).extracting(ReactionService.ReactionActor::userId)
                .containsExactly(a.getActorId());
        assertThat(first.totalCount()).isNull();
        var decoded = new String(java.util.Base64.getUrlDecoder().decode(first.nextCursor()),
                java.nio.charset.StandardCharsets.UTF_8);
        assertThat(decoded).contains(a.getActorId().toString())
                .doesNotContain(hidden.getActorId().toString(), missing.getActorId().toString(),
                        hidden.getCreatedAt().toString(), missing.getCreatedAt().toString());
        // Legacy array is filtered by the same gate, independently of downstream hydration.
        when(reactions.findActorsFirstPage("POST", post, 51)).thenReturn(List.of(hidden, a, missing, b));
        assertThat(service.actors(viewer, ReactionTarget.POST, post, null)).containsExactly(a.getActorId(), b.getActorId());
    }

}
