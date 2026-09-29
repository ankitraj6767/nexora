package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.notifications.infrastructure.PairBudgetStore;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.posts.api.PostEvents;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.NotificationPreferences;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * {@code EVENT_DISCUSSION}: the category's flags and copy, the handler's recipient rules, and the pipeline's block,
 * budget and grouping gates as they apply to it.
 */
@DisplayName("EVENT_DISCUSSION notification")
class EventDiscussionNotificationTest {

    private static final Instant NOW = Instant.parse("2026-10-02T18:00:00Z");
    private static final UUID EVENT = UUID.fromString("01998f50-0000-7000-8000-00000000e001");
    private static final UUID POST = UUID.fromString("01998f50-0000-7000-8000-00000000a001");
    private static final UUID HOST = UUID.fromString("01998f50-0000-7000-8000-000000000b01");
    private static final UUID COHOST = UUID.fromString("01998f50-0000-7000-8000-000000000c02");
    private static final UUID AUTHOR = UUID.fromString("01998f50-0000-7000-8000-000000000a03");

    @Nested
    @DisplayName("category")
    class Category {

        @Test
        @DisplayName("is discretionary, groupable, and emails nobody by default")
        void flags() {
            NotificationCategory category = NotificationCategory.EVENT_DISCUSSION;
            assertThat(category.isCritical()).isFalse();
            assertThat(category.isGroupable()).isTrue();
            assertThat(category.isEmailByDefault()).isFalse();
            assertThat(category.hasOwnEmail()).isFalse();
        }

        @Test
        @DisplayName("defaults to in-app and push on, email off")
        void defaults() {
            NotificationPreferences defaults = NotificationPreferences.defaults();
            NotificationCategory category = NotificationCategory.EVENT_DISCUSSION;
            assertThat(defaults.allows(category, NotificationPreferences.Channel.IN_APP)).isTrue();
            assertThat(defaults.allows(category, NotificationPreferences.Channel.PUSH)).isTrue();
            assertThat(defaults.allows(category, NotificationPreferences.Channel.EMAIL)).isFalse();
        }

        @Test
        @DisplayName("has copy naming the author in both locales, and opens the event's discussion")
        void copy() {
            for (String locale : new String[]{"en", "hi"}) {
                NotificationCopy.Copy copy = NotificationCopy.of(NotificationCategory.EVENT_DISCUSSION, "Priya",
                        "SENDER_ONLY", locale, "Nexora", "EVENT", EVENT);
                assertThat(copy.body()).as(locale).contains("Priya");
                // The mobile route reads `focus`, the web page follows the anchor: a push lands on the discussion.
                assertThat(copy.path()).isEqualTo("/e/" + EVENT + "?focus=discussion#discussion-heading");
            }
            // A generic-preview push still opens the discussion; only the words are withheld.
            assertThat(NotificationCopy.of(NotificationCategory.EVENT_DISCUSSION, "Priya", "GENERIC", "en",
                    "Nexora", "EVENT", EVENT).path()).isEqualTo("/e/" + EVENT + "?focus=discussion#discussion-heading");
            assertThat(NotificationCopy.path(NotificationCategory.EVENT_DISCUSSION, "EVENT", null))
                    .isEqualTo("/events");
            assertThat(NotificationCopy.path(NotificationCategory.EVENT_INVITE, "EVENT", EVENT))
                    .as("only the discussion category focuses the discussion")
                    .isEqualTo("/e/" + EVENT);
        }
    }

    @Nested
    @DisplayName("handler")
    class Handler {

        private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
        private final NotificationService service = Mockito.mock(NotificationService.class);
        private final NotificationEventHandler handler = new NotificationEventHandler(service);

        private void deliver(JsonNode payload) {
            handler.handle(new OutboxEvent(UUID.randomUUID(), "post", POST,
                    PostEvents.EventDiscussionPosted.TYPE, 1, payload.toString(), AUTHOR, "test", NOW), payload);
        }

        @Test
        @DisplayName("tells every host and co-host, as the author, about the event")
        void notifiesHosts() {
            assertThat(handler.handles()).contains(PostEvents.EventDiscussionPosted.TYPE);

            deliver(json.valueToTree(new PostEvents.EventDiscussionPosted(Uuid7.generate(), EVENT, POST, AUTHOR,
                    List.of(HOST, COHOST), NOW)));

            ArgumentCaptor<NotificationService.Notify> sent = ArgumentCaptor.forClass(NotificationService.Notify.class);
            verify(service, times(2)).notify(sent.capture());
            assertThat(sent.getAllValues()).extracting(NotificationService.Notify::recipientId)
                    .containsExactly(HOST, COHOST);
            assertThat(sent.getAllValues()).allSatisfy(notify -> {
                assertThat(notify.category()).isEqualTo(NotificationCategory.EVENT_DISCUSSION);
                assertThat(notify.actorId()).isEqualTo(AUTHOR);
                assertThat(notify.targetType()).isEqualTo("EVENT");
                assertThat(notify.targetId()).isEqualTo(EVENT);
            });
        }

        @Test
        @DisplayName("never tells the author, even when a publisher lists them")
        void neverTheAuthor() {
            deliver(json.valueToTree(new PostEvents.EventDiscussionPosted(Uuid7.generate(), EVENT, POST, HOST,
                    List.of(HOST, COHOST), NOW)));

            ArgumentCaptor<NotificationService.Notify> sent = ArgumentCaptor.forClass(NotificationService.Notify.class);
            verify(service).notify(sent.capture());
            assertThat(sent.getValue().recipientId()).isEqualTo(COHOST);
        }

        @Test
        @DisplayName("a malformed payload notifies nobody")
        void malformed() {
            deliver(json.createObjectNode().put("eventRef", "nope").put("authorId", AUTHOR.toString()));
            verifyNoInteractions(service);
        }

        @Test
        @DisplayName("the audience is bounded")
        void bounded() {
            List<UUID> many = java.util.stream.IntStream.range(0, 40).mapToObj(i -> Uuid7.generate()).toList();
            deliver(json.valueToTree(new PostEvents.EventDiscussionPosted(Uuid7.generate(), EVENT, POST, AUTHOR,
                    many, NOW)));
            verify(service, times(NotificationEventHandler.MAX_EVENT_HOSTS_NOTIFIED)).notify(any());
        }
    }

    @Nested
    @DisplayName("pipeline")
    class Pipeline {

        private final NotificationRepository rows = Mockito.mock(NotificationRepository.class);
        private final NotificationGroupStore groups = Mockito.mock(NotificationGroupStore.class);
        private final PairBudgetStore budgets = Mockito.mock(PairBudgetStore.class);
        private final NotificationPreferenceCheck preferences = Mockito.mock(NotificationPreferenceCheck.class);
        private final SocialGraph graph = Mockito.mock(SocialGraph.class);
        private final MutedKeywords mutedKeywords = Mockito.mock(MutedKeywords.class);
        private final InteractionLimits limits = Mockito.mock(InteractionLimits.class);

        private final NotificationService service = new NotificationService(rows, groups, budgets, preferences,
                graph, Mockito.mock(RealtimeBus.class), PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC),
                Mockito.mock(NotificationDeliveryService.class), mutedKeywords, limits, List.of());

        Pipeline() {
            when(preferences.allowsInApp(any(UUID.class), any(NotificationCategory.class))).thenReturn(true);
            when(mutedKeywords.matcherFor(any(), any())).thenReturn(MutedKeywordMatcher.NONE);
            when(budgets.tryConsume(any(), any(), any())).thenReturn(true);
            when(rows.save(any(NotificationEntity.class))).thenAnswer(call -> call.getArgument(0));
        }

        private NotificationService.Notify post(UUID author) {
            return NotificationService.Notify.of(HOST, NotificationCategory.EVENT_DISCUSSION, author, "EVENT", EVENT);
        }

        @Test
        @DisplayName("the first author opens a group on the event and writes one row")
        void firstOpensGroup() {
            UUID group = Uuid7.generate();
            when(groups.record(eq(HOST), eq(NotificationCategory.EVENT_DISCUSSION), eq("EVENT"), eq(EVENT),
                    eq(AUTHOR), any())).thenReturn(new NotificationGroupStore.GroupResult(group, true));

            assertThat(service.notify(post(AUTHOR))).hasValueSatisfying(row -> {
                assertThat(row.getGroupId()).isEqualTo(group);
                assertThat(row.getCategory()).isEqualTo(NotificationCategory.EVENT_DISCUSSION);
            });
        }

        @Test
        @DisplayName("a second author joins the open group: 'X and 1 other posted', no second row")
        void secondJoinsGroup() {
            UUID other = Uuid7.generate();
            when(groups.record(eq(HOST), eq(NotificationCategory.EVENT_DISCUSSION), eq("EVENT"), eq(EVENT),
                    eq(other), any())).thenReturn(new NotificationGroupStore.GroupResult(Uuid7.generate(), false));

            assertThat(service.notify(post(other))).isEmpty();
            verify(rows, never()).save(any());
        }

        @Test
        @DisplayName("a blocked pair is never notified and spends no budget")
        void blocked() {
            when(graph.blockedEitherWay(AUTHOR, HOST)).thenReturn(true);

            assertThat(service.notify(post(AUTHOR))).isEmpty();
            verify(budgets, never()).tryConsume(any(), any(), any());
            verify(groups, never()).record(any(), any(), anyString(), any(), any(), any());
            verify(rows, never()).save(any());
        }

        @Test
        @DisplayName("the per-pair budget caps one author's pings to one host")
        void budget() {
            when(budgets.tryConsume(AUTHOR, HOST, NOW)).thenReturn(false);

            assertThat(service.notify(post(AUTHOR))).isEmpty();
            verify(groups, never()).record(any(), any(), anyString(), any(), any(), any());
            verify(rows, never()).save(any());
        }

        @Test
        @DisplayName("the host's preference turns it off")
        void preference() {
            when(preferences.allowsInApp(HOST, NotificationCategory.EVENT_DISCUSSION)).thenReturn(false);

            assertThat(service.notify(post(AUTHOR))).isEmpty();
            verify(budgets, never()).tryConsume(any(), any(), any());
        }

        @Test
        @DisplayName("an author the host restricts does not ping them")
        void restricted() {
            when(graph.restricts(HOST, AUTHOR)).thenReturn(true);

            assertThat(service.notify(post(AUTHOR))).isEmpty();
            verify(budgets, never()).tryConsume(any(), any(), any());
        }

        @Test
        @DisplayName("an author posting in their own event is not told")
        void self() {
            assertThat(service.notify(NotificationService.Notify.of(HOST, NotificationCategory.EVENT_DISCUSSION,
                    HOST, "EVENT", EVENT))).isEmpty();
            verifyNoInteractions(graph, budgets, groups);
        }
    }
}
