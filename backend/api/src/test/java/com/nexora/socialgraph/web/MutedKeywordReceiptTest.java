package com.nexora.socialgraph.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.domain.GraphListService;
import com.nexora.socialgraph.domain.MuteEntity;
import com.nexora.socialgraph.domain.OwnGraphListService;
import com.nexora.socialgraph.domain.RelationshipWriteService;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class MutedKeywordReceiptTest {
    @Test void postReturnsCommittedServiceReceiptWithoutRereadingMutableTray() {
        var actor = new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN");
        var writes = mock(RelationshipWriteService.class);
        var controller = new GraphController(writes, mock(SocialGraph.class), mock(GraphListService.class),
                mock(PrivacyDecisionService.class), mock(OwnGraphListService.class));
        Instant now = Instant.parse("2026-12-01T10:00:00.123456Z");
        var receipt = new RelationshipWriteService.MutedKeyword("fixture", MuteEntity.Scope.FEED,
                now.plus(Duration.ofDays(7)), now);
        when(writes.muteKeyword(actor, "Fixture", MuteEntity.Scope.FEED, Duration.ofDays(7))).thenReturn(receipt);
        CurrentPrincipal.set(actor);
        try {
            assertThat(controller.muteKeyword(new GraphController.MuteKeywordRequest("Fixture",
                    MuteEntity.Scope.FEED, 7))).isEqualTo(new GraphController.MutedKeywordView(
                    "fixture", "FEED", receipt.expiresAt(), now));
            verify(writes).muteKeyword(actor, "Fixture", MuteEntity.Scope.FEED, Duration.ofDays(7));
            verifyNoMoreInteractions(writes);
        } finally {
            CurrentPrincipal.clear();
        }
    }
}
