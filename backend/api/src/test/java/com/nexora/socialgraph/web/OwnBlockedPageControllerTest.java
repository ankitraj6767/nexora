package com.nexora.socialgraph.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.domain.GraphListService;
import com.nexora.socialgraph.domain.OwnGraphListService;
import com.nexora.socialgraph.domain.RelationshipWriteService;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class OwnBlockedPageControllerTest {
    @Test void legacyArrayAndTupleContinuationUseCurrentActorOnly() {
        var actor=new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
        var writes=mock(RelationshipWriteService.class);
        var controller=new GraphController(writes,mock(SocialGraph.class),mock(GraphListService.class),
                mock(PrivacyDecisionService.class),mock(OwnGraphListService.class));
        Instant time=Instant.parse("2026-12-26T10:00:00.123456Z");
        UUID id=UUID.randomUUID(),old=UUID.randomUUID();
        when(writes.blockedByCaller(actor,null,null,20)).thenReturn(
                List.of(new RelationshipWriteService.Blocked(id,time)));
        when(writes.blockedByCaller(actor,time,id,20)).thenReturn(
                List.of(new RelationshipWriteService.Blocked(old,time)));
        CurrentPrincipal.set(actor);
        try {
            assertThat(controller.blocks(null,null,20)).containsExactly(new GraphController.BlockedView(id,time));
            assertThat(controller.blocks(time,id,20)).containsExactly(new GraphController.BlockedView(old,time));
            verify(writes).blockedByCaller(actor,null,null,20);
            verify(writes).blockedByCaller(actor,time,id,20);
            verifyNoMoreInteractions(writes);
        } finally {
            CurrentPrincipal.clear();
        }
    }
}
