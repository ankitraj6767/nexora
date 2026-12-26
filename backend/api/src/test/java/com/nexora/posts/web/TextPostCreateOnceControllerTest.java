package com.nexora.posts.web;

import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.domain.TextPostCreateOnceService;
import com.nexora.privacy.api.Audience;
import org.junit.jupiter.api.Test;

import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class TextPostCreateOnceControllerTest {
    @Test void rejectsUnsupportedContextInsteadOfDroppingItAndDoesNotUseGenericReplay() throws Exception {
        var mapper = new PlatformConfiguration().nexoraObjectMapper();
        var key=UUID.randomUUID();
        var ordinary=mapper.createObjectNode().put("clientRequestId",key.toString())
                .put("body","Fixture").put("audience","FRIENDS");
        var request=mapper.treeToValue(ordinary,TextPostCreateOnceController.CreateTextOnceRequest.class);
        assertThat(request.clientRequestId()).isEqualTo(key);
        for(String field : java.util.List.of("mediaAssetIds","communityId","authorPageId","scheduledFor","poll","location")) {
            var unsupported=ordinary.deepCopy().putNull(field);
            assertThatThrownBy(()->mapper.treeToValue(unsupported,TextPostCreateOnceController.CreateTextOnceRequest.class))
                    .isInstanceOf(com.fasterxml.jackson.core.JsonProcessingException.class);
        }
        var service=mock(TextPostCreateOnceService.class);
        var controller=new TextPostCreateOnceController(service);
        var actor=new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
        CurrentPrincipal.set(actor);
        try {
            assertThatThrownBy(()->controller.createOnce(request,"generic-key")).isInstanceOfSatisfying(
                    NexoraException.class,failure->assertThat(failure.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            verifyNoInteractions(service);
            controller.createOnce(request,null);
            verify(service).create(actor,key,new TextPostCreateOnceService.TextCommand(
                    "Fixture",Audience.FRIENDS,null,true,null));
            verifyNoMoreInteractions(service);
        } finally {
            CurrentPrincipal.clear();
        }
    }
}
