package com.nexora.socialgraph.web;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.domain.GraphListService;
import com.nexora.socialgraph.domain.OwnGraphListService;
import com.nexora.socialgraph.domain.RelationshipWriteService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import java.util.UUID;
import java.util.Set;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class OutgoingFollowReceiptTest {
    private final UUID owner = UUID.randomUUID(), target = UUID.randomUUID();
    private final SocialGraph graph = mock(SocialGraph.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final GraphController controller = new GraphController(mock(RelationshipWriteService.class),
            graph, mock(GraphListService.class), privacy, mock(OwnGraphListService.class));
    private final NexoraPrincipal viewer = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN");

    @BeforeEach void setup() {
        CurrentPrincipal.set(viewer);
        when(privacy.canViewProfile(viewer, target)).thenReturn(PrivacyDecision.allow());
        when(graph.relationship(owner, target)).thenReturn(Relationship.none(owner, target));
    }
    @AfterEach void clear() { CurrentPrincipal.clear(); }

    @Test void authoritativeOwnPendingAndActiveAreDifferentReceipts() {
        when(graph.outgoingFollowState(owner, target)).thenReturn(SocialGraph.OutgoingFollowState.PENDING);
        var pending = controller.relationship(target);
        assertThat(pending.followPending()).isTrue();
        assertThat(pending.following()).isFalse();
        assertThat(pending.followedBy()).isFalse();
        verify(graph).outgoingFollowState(owner, target);

        // A stale batch relationship cannot overwrite the exact primary receipt after approval.
        when(graph.outgoingFollowState(owner, target)).thenReturn(SocialGraph.OutgoingFollowState.ACTIVE);
        var active = controller.relationship(target);
        assertThat(active.followPending()).isFalse();
        assertThat(active.following()).isTrue();
        when(graph.outgoingFollowState(owner, target)).thenReturn(SocialGraph.OutgoingFollowState.NONE);
        assertThat(controller.relationship(target).followPending()).isFalse();
        assertThat(controller.relationship(target).following()).isFalse();
    }

    @Test void hiddenProfileDoesNotLookupAnOutgoingEdgeAndLiveBlockIsNotFound() {
        when(privacy.canViewProfile(viewer, target)).thenReturn(PrivacyDecision.denyNotFound(
                ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "fixture"));
        assertThatThrownBy(() -> controller.relationship(target)).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(ErrorCode.USER_NOT_FOUND));
        verifyNoInteractions(graph);

        when(privacy.canViewProfile(viewer, target)).thenReturn(PrivacyDecision.allow());
        when(graph.outgoingFollowState(owner, target)).thenReturn(SocialGraph.OutgoingFollowState.BLOCKED);
        assertThatThrownBy(() -> controller.relationship(target)).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(ErrorCode.USER_NOT_FOUND));
    }
}
