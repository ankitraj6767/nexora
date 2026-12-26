package com.nexora.moderation.web;

import com.nexora.moderation.domain.WellbeingService;
import com.nexora.moderation.domain.WellbeingService.Category;
import com.nexora.moderation.domain.WellbeingService.PreferenceView;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.security.CurrentPrincipal;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/** Own wellbeing preferences. There is deliberately no reviewer-id argument or staff listing. */
@RestController
@RequestMapping("/api/v1/moderation/wellbeing/opt-outs")
public class WellbeingController {
    private final WellbeingService wellbeing;

    public WellbeingController(WellbeingService wellbeing) {
        this.wellbeing = wellbeing;
    }

    @GetMapping
    @RequiresPermission(Permission.MODERATION_WELLBEING_OPTOUT_OWN)
    public List<PreferenceView> ownOptOuts() {
        return wellbeing.own(CurrentPrincipal.require());
    }

    @PostMapping
    @RequiresPermission(Permission.MODERATION_WELLBEING_OPTOUT_OWN)
    public PreferenceView optOut(@Valid @RequestBody OptOutRequest request) {
        return wellbeing.optOut(CurrentPrincipal.require(), request.category());
    }

    @DeleteMapping("/{category}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @RequiresPermission(Permission.MODERATION_WELLBEING_OPTOUT_OWN)
    public void optIn(@PathVariable Category category, @RequestParam UUID preferenceId) {
        wellbeing.optIn(CurrentPrincipal.require(), category, preferenceId);
    }

    public record OptOutRequest(@NotNull Category category) {}
}
