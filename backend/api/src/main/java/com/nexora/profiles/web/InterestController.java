package com.nexora.profiles.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.profiles.api.InterestProfile;
import com.nexora.profiles.domain.InterestService;
import com.nexora.profiles.domain.InterestChoice;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Interests.
 *
 * <p>{@code /api/v1/interests} rather than under {@code /users}: the vocabulary is not about any user, and a
 * literal segment under {@code /users/} collides with {@code /users/{handle}} for anybody whose handle is that
 * word ({@code V1020}).
 */
@RestController
@RequestMapping("/api/v1")
public class InterestController {

    private final InterestService interests;

    public InterestController(InterestService interests) {
        this.interests = interests;
    }

    /**
     * The topics an account may choose, in display order. Clients localise by {@code key}; the vocabulary carries
     * no display names of its own ({@code V1003}).
     */
    @GetMapping("/interests")
    @PermitAnonymous(reason = "A static, curated vocabulary with no user data in it, needed by onboarding "
            + "screens that may render before the session is established.")
    public List<InterestTopic> vocabulary() {
        return interests.vocabulary().stream().map(InterestTopic::of).toList();
    }

    /** The caller's own interests. Visible to nobody else. */
    @GetMapping("/users/me/interests")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public MyInterests mine() {
        return MyInterests.of(interests.mine(CurrentPrincipal.require()));
    }

    /**
     * Replaces the caller's interests with exactly this set: at most 30 keys from {@code GET /interests}. An empty
     * list clears them. An unknown key refuses the whole request.
     */
    @PutMapping("/users/me/interests")
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public MyInterests replace(@Valid @RequestBody ReplaceInterestsRequest request) {
        return MyInterests.of(interests.replace(CurrentPrincipal.require(), request.keys()));
    }

    // ------------------------------------------------------------------ payloads

    /** @param keys topic keys; duplicates collapse. Bounded here as well as in the service */
    public record ReplaceInterestsRequest(@NotNull @Size(max = 60) List<@Size(max = 48) String> keys) {
    }

    /**
     * @param hashtags the tags this topic covers — what choosing it adds to the feed's interest signal
     */
    public record InterestTopic(UUID id, String key, String category, int sortOrder, List<String> hashtags) {
        static InterestTopic of(InterestProfile.Topic topic) {
            return new InterestTopic(topic.id(), topic.key(), topic.category(), topic.sortOrder(),
                    topic.hashtags().stream().sorted().toList());
        }
    }

    /** @param maxInterests the cap, so a picker can disable itself instead of being refused */
    public record MyInterests(List<ChosenInterest> interests, int maxInterests) {
        static MyInterests of(List<InterestChoice> chosen) {
            return new MyInterests(chosen.stream()
                    .map(row -> new ChosenInterest(row.topicId(), row.key(), row.category(), row.createdAt()))
                    .toList(), InterestService.MAX_INTERESTS);
        }
    }

    public record ChosenInterest(UUID topicId, String key, String category, Instant chosenAt) {
    }
}
