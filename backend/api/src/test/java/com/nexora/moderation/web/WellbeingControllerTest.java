package com.nexora.moderation.web;

import com.nexora.moderation.domain.WellbeingService;
import com.nexora.moderation.domain.WellbeingService.Category;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

class WellbeingControllerTest {
    private final WellbeingService service = mock(WellbeingService.class);
    private final WellbeingController controller = new WellbeingController(service);

    @AfterEach void clear() { CurrentPrincipal.clear(); }

    @Test
    void onlyCurrentAuthenticatedReviewerIsPassedAndAllRoutesRequireOwnPermission() throws Exception {
        var reviewer = new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_WELLBEING_OPTOUT_OWN), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T3, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"), null, null, "en", null);
        UUID preferenceId = UUID.randomUUID();
        CurrentPrincipal.set(reviewer);
        controller.ownOptOuts();
        controller.optOut(new WellbeingController.OptOutRequest(Category.CHILD_SAFETY));
        controller.optIn(Category.CHILD_SAFETY, preferenceId);
        verify(service).own(reviewer);
        verify(service).optOut(reviewer, Category.CHILD_SAFETY);
        verify(service).optIn(reviewer, Category.CHILD_SAFETY, preferenceId);
        for (var method : WellbeingController.class.getDeclaredMethods()) {
            assertThat(method.getAnnotation(RequiresPermission.class).value())
                    .containsExactly(Permission.MODERATION_WELLBEING_OPTOUT_OWN);
        }
        assertThat(Category.values()).containsExactly(Category.CHILD_SAFETY, Category.GRAPHIC_VIOLENCE,
                Category.NON_CONSENSUAL_INTIMATE_IMAGERY, Category.ANIMAL_ABUSE,
                Category.SELF_HARM_OR_SUICIDE, Category.TERRORISM_OR_VIOLENT_EXTREMISM);
    }

    @Test
    void anonymousCannotReachPreferenceServiceThroughAnyHandler() {
        CurrentPrincipal.clear();
        assertThatThrownBy(controller::ownOptOuts).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(ErrorCode.UNAUTHENTICATED));
        assertThatThrownBy(() -> controller.optOut(new WellbeingController.OptOutRequest(Category.CHILD_SAFETY)))
                .isInstanceOfSatisfying(NexoraException.class,
                        error -> assertThat(error.code()).isEqualTo(ErrorCode.UNAUTHENTICATED));
        assertThatThrownBy(() -> controller.optIn(Category.CHILD_SAFETY, UUID.randomUUID()))
                .isInstanceOfSatisfying(NexoraException.class,
                        error -> assertThat(error.code()).isEqualTo(ErrorCode.UNAUTHENTICATED));
        verifyNoInteractions(service);
    }
}
