package com.nexora.posts.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.domain.BookmarkService;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class BookmarkSaveRequestTest {
    @Test void additiveFlagDoesNotChangeLegacyDefaultOrExplicitMove() {
        var actor = new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN");
        UUID id = UUID.randomUUID();
        var service = mock(BookmarkService.class);
        var controller = new BookmarkController(service);
        var kept = new BookmarkService.Saved(id, "Fixture", Instant.parse("2026-12-01T10:00:00Z"), false);
        when(service.save(actor, id, null, true)).thenReturn(kept);
        CurrentPrincipal.set(actor);
        try {
            assertThat(controller.save(id, new BookmarkController.SaveRequest(null, true))).isEqualTo(kept);
            controller.save(id, null);
            controller.save(id, new BookmarkController.SaveRequest(null, null));
            controller.save(id, new BookmarkController.SaveRequest("Fixture", false));
            verify(service).save(actor, id, null, true);
            verify(service, times(2)).save(actor, id, null, false);
            verify(service).save(actor, id, "Fixture", false);
            verifyNoMoreInteractions(service);
        } finally {
            CurrentPrincipal.clear();
        }
    }
}
