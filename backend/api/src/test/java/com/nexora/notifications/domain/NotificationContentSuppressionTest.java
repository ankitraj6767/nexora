package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.api.NotificationTextSource;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.notifications.infrastructure.PairBudgetStore;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Stage 3b of {@code NotificationService.notify}: a restricted or limited actor, or content matching a muted keyword,
 * raises no notification — and does not spend the per-pair budget either.
 */
@DisplayName("notifications: restrict, interaction limits and muted keywords suppress content notifications")
class NotificationContentSuppressionTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final UUID recipient = Uuid7.generate();
    private final UUID actor = Uuid7.generate();
    private final UUID commentId = Uuid7.generate();

    private final NotificationRepository notifications = Mockito.mock(NotificationRepository.class);
    private final PairBudgetStore budgets = Mockito.mock(PairBudgetStore.class);
    private final NotificationPreferenceCheck preferences = Mockito.mock(NotificationPreferenceCheck.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final MutedKeywords mutedKeywords = Mockito.mock(MutedKeywords.class);
    private final InteractionLimits limits = Mockito.mock(InteractionLimits.class);
    private final NotificationTextSource comments = new NotificationTextSource() {
        @Override
        public String targetType() {
            return "COMMENT";
        }

        @Override
        public Optional<String> textOf(UUID targetId) {
            return Optional.of("No SPOILERS for the finale, please");
        }
    };

    private final NotificationService service = new NotificationService(notifications,
            Mockito.mock(NotificationGroupStore.class), budgets, preferences, socialGraph,
            Mockito.mock(RealtimeBus.class), PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC),
            Mockito.mock(NotificationDeliveryService.class), mutedKeywords, limits, List.of(comments));

    NotificationContentSuppressionTest() {
        when(preferences.allowsInApp(any(UUID.class), any(NotificationCategory.class))).thenReturn(true);
        when(mutedKeywords.matcherFor(any(), any())).thenReturn(MutedKeywordMatcher.NONE);
    }

    private NotificationService.Notify comment(NotificationCategory category) {
        return NotificationService.Notify.of(recipient, category, actor, "COMMENT", commentId);
    }

    @Test
    @DisplayName("the recipient restricts the actor: no mention, comment or reply notification, no budget spent")
    void restricted() {
        when(socialGraph.restricts(recipient, actor)).thenReturn(true);
        for (NotificationCategory category : List.of(NotificationCategory.MENTION, NotificationCategory.COMMENT,
                NotificationCategory.REPLY)) {
            assertThat(service.notify(comment(category))).isEmpty();
        }
        verify(budgets, never()).tryConsume(any(), any(), any());
        verify(notifications, never()).save(any());
    }

    @Test
    @DisplayName("interaction limits suppress mentions under MENTIONS and comments/replies under COMMENTS")
    void limited() {
        when(limits.limits(recipient, actor, InteractionLimits.Surface.MENTIONS)).thenReturn(true);
        assertThat(service.suppressedForContent(comment(NotificationCategory.MENTION))).isTrue();
        assertThat(service.suppressedForContent(comment(NotificationCategory.REPLY))).isFalse();

        when(limits.limits(recipient, actor, InteractionLimits.Surface.COMMENTS)).thenReturn(true);
        assertThat(service.suppressedForContent(comment(NotificationCategory.REPLY))).isTrue();
    }

    @Test
    @DisplayName("a muted keyword in the comment suppresses it, whole-word and case-insensitive")
    void keyword() {
        when(mutedKeywords.matcherFor(recipient, MutedKeywords.Surface.NOTIFICATIONS))
                .thenReturn(MutedKeywordMatcher.of(List.of("spoilers")));
        assertThat(service.notify(comment(NotificationCategory.COMMENT))).isEmpty();
        verify(budgets, never()).tryConsume(any(), any(), any());

        when(mutedKeywords.matcherFor(recipient, MutedKeywords.Surface.NOTIFICATIONS))
                .thenReturn(MutedKeywordMatcher.of(List.of("spoil")));
        assertThat(service.suppressedForContent(comment(NotificationCategory.COMMENT)))
                .as("'spoil' is not a whole word in 'SPOILERS'").isFalse();
    }

    @Test
    @DisplayName("reactions, follows and targets without a text source are never content-suppressed")
    void notContent() {
        when(socialGraph.restricts(recipient, actor)).thenReturn(true);
        assertThat(service.suppressedForContent(NotificationService.Notify.of(recipient,
                NotificationCategory.REACTION, actor, "POST", Uuid7.generate()))).isFalse();
        assertThat(service.suppressedForContent(NotificationService.Notify.of(recipient,
                NotificationCategory.FOLLOW, actor, "USER", actor))).isFalse();

        when(socialGraph.restricts(recipient, actor)).thenReturn(false);
        when(mutedKeywords.matcherFor(any(), any())).thenReturn(MutedKeywordMatcher.of(List.of("finale")));
        assertThat(service.suppressedForContent(NotificationService.Notify.of(recipient,
                NotificationCategory.MENTION, actor, "STORY", Uuid7.generate())))
                .as("no STORY text source is registered").isFalse();
    }
}
