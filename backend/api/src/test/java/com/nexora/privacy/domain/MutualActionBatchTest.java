package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.infrastructure.PrivacySettingsRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.domain.SocialGraphService;
import org.junit.jupiter.api.Test;

import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class MutualActionBatchTest {
    @Test void batchUsesSameReachabilityAndDeniesIncompleteRelationshipWithoutGuessing() {
        UUID viewer=UUID.randomUUID(),active=UUID.randomUUID(),blocked=UUID.randomUUID(),inactive=UUID.randomUUID(),
                missing=UUID.randomUUID(),unknownRelationship=UUID.randomUUID();
        var actor=new NexoraPrincipal(viewer,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
        var graph=mock(SocialGraphService.class);var accounts=mock(AccountDirectory.class);
        when(accounts.findAllById(any())).thenReturn(List.of(account(active,NexoraPrincipal.AccountState.ACTIVE),
                account(blocked,NexoraPrincipal.AccountState.ACTIVE),account(inactive,NexoraPrincipal.AccountState.SUSPENDED),
                account(unknownRelationship,NexoraPrincipal.AccountState.ACTIVE)));
        var blockedPair=new Relationship(viewer,blocked,false,true,false,false,false,false,false,false,-1);
        when(graph.relationships(eq(viewer),any())).thenReturn(Map.of(active,Relationship.none(viewer,active),blocked,blockedPair,
                inactive,Relationship.none(viewer,inactive),missing,Relationship.none(viewer,missing)));
        var settings=mock(PrivacySettingsRepository.class);var codec=mock(PrivacySettingsCodec.class);
        var service=new PrivacyDecisionServiceImpl(graph,accounts,settings,codec,new VisibilityEvaluator());
        var decisions=service.canCompleteMutualActionBatch(actor,List.of(active,blocked,inactive,missing,unknownRelationship,active));
        assertThat(decisions).hasSize(5);
        assertThat(decisions.get(active).isAllowed()).isTrue();
        assertThat(decisions.get(blocked).rule()).isEqualTo(PrivacyDecision.Rule.BLOCK);
        assertThat(decisions.get(inactive).rule()).isEqualTo(PrivacyDecision.Rule.ACCOUNT_STATE);
        assertThat(decisions.get(missing).isDenied()).isTrue();
        assertThat(decisions.get(unknownRelationship).isDenied()).isTrue();
        assertThat(decisions.get(unknownRelationship).rule()).isEqualTo(PrivacyDecision.Rule.NONE);
        verify(graph,times(1)).relationships(eq(viewer),any());verify(accounts,times(1)).findAllById(any());
        verifyNoInteractions(settings,codec);
    }
    private static AccountDirectory.Account account(UUID id,NexoraPrincipal.AccountState state) {
        return new AccountDirectory.Account(id,"fixture","Fixture",state,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false);
    }
}
