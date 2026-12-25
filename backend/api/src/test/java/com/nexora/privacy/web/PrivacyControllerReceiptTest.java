package com.nexora.privacy.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.*;
import com.nexora.privacy.domain.PrivacySettingsService;
import org.junit.jupiter.api.Test;

import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class PrivacyControllerReceiptTest {
    @Test void updateReturnsTheCommittedMergeInsteadOfASecondPotentiallyDifferentRead() {
        UUID user=UUID.randomUUID();
        var actor=new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
        var values=new EnumMap<PrivacySetting,Object>(PrivacySetting.class);
        values.putAll(PrivacySettings.defaults(user,false).values());
        values.put(PrivacySetting.PROFILE_VISIBILITY,PrivacyLevel.FRIENDS);
        values.put(PrivacySetting.ANALYTICS_TELEMETRY,false);
        var merged=new PrivacySettings(user,values,Set.of(PrivacySetting.PROFILE_VISIBILITY.key(),PrivacySetting.ANALYTICS_TELEMETRY.key()),false);
        var service=mock(PrivacySettingsService.class);
        var changes=Map.<String,Object>of(PrivacySetting.PROFILE_VISIBILITY.key(),"FRIENDS");
        when(service.update(actor,changes)).thenReturn(merged);
        CurrentPrincipal.set(actor);
        try {
            var response=new PrivacyController(service).update(new PrivacyController.UpdateSettingsRequest(changes));
            assertThat(response.minor()).isFalse();
            assertThat(response.settings()).filteredOn(s->s.key().equals(PrivacySetting.PROFILE_VISIBILITY.key())).singleElement()
                    .satisfies(s->{assertThat(s.value()).isEqualTo("FRIENDS");assertThat(s.explicit()).isTrue();});
            assertThat(response.settings()).filteredOn(s->s.key().equals(PrivacySetting.ANALYTICS_TELEMETRY.key())).singleElement()
                    .satisfies(s->{assertThat(s.value()).isEqualTo("false");assertThat(s.explicit()).isTrue();});
            verify(service).update(actor,changes);verify(service,never()).own(any());
        }finally{CurrentPrincipal.clear();}
    }
}
