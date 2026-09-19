package com.nexora.notifications.web;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.domain.NotificationEntity;
import com.nexora.notifications.domain.NotificationService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The notification payload, from the write factory to the wire.
 *
 * <h2>What these pin</h2>
 * A {@code FRIEND_REQUEST} row is the only tray entry that carries an <em>action</em>, and accept/decline take a
 * request id that deliberately is not the {@code targetId}. Two properties therefore have to hold together, and
 * each is uninteresting without the other:
 *
 * <ul>
 *   <li>the write side puts the request id somewhere durable ({@link NotificationService.Notify#withIds});</li>
 *   <li>the read side lets a client see it ({@code NotificationView.payloadOf}).</li>
 * </ul>
 *
 * <p>The flattening tests are the ones worth keeping. The column's contract is "ids and counts, never text", and
 * that contract is enforced by convention at every write site. The view flattens to one level of scalars so that
 * a future writer who ignores the contract produces a <em>missing field</em> rather than post text in a row that
 * outlives the post.
 */
class NotificationPayloadViewTest {

    private static final UUID RECIPIENT = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID ACTOR = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final UUID REQUEST = UUID.fromString("01998f42-2222-7c02-8bd4-9911aa22bb44");
    private static final Instant NOW = Instant.parse("2026-09-19T12:00:00Z");

    @Nested
    @DisplayName("Notify.withIds")
    class WriteSide {

        @Test
        @DisplayName("serialises the ids as a flat JSON object")
        void serialisesIds() {
            NotificationService.Notify notify = NotificationService.Notify.withIds(
                    RECIPIENT, NotificationCategory.FRIEND_REQUEST, ACTOR, "USER", ACTOR,
                    Map.of("requestId", REQUEST));

            assertThat(notify.payloadJson()).isEqualTo("{\"requestId\":\"" + REQUEST + "\"}");
        }

        @Test
        @DisplayName("keeps the target on the requester, so duplicate suppression stays per person")
        void targetIsStillTheActor() {
            // The whole reason the id is in the payload rather than in targetId. Stage 2 of notify() suppresses
            // duplicates on (recipient, category, actor, targetId). Keying the target on the request instead
            // would make every send a distinct row — and cancelling deliberately starts no cooldown, so a
            // cancel/resend loop would append tray rows indefinitely, from the one account the recipient is
            // least willing to hear from repeatedly.
            NotificationService.Notify notify = NotificationService.Notify.withIds(
                    RECIPIENT, NotificationCategory.FRIEND_REQUEST, ACTOR, "USER", ACTOR,
                    Map.of("requestId", REQUEST));

            assertThat(notify.targetId()).isEqualTo(ACTOR);
            assertThat(notify.targetType()).isEqualTo("USER");
        }

        @Test
        @DisplayName("an empty map is a programming error, not an empty payload")
        void emptyMapIsRejected() {
            // Writing "{}" would make "no payload" and "an empty payload" two different things on the wire when
            // only the first is ever true.
            assertThatThrownBy(() -> NotificationService.Notify.withIds(
                    RECIPIENT, NotificationCategory.FRIEND_REQUEST, ACTOR, "USER", ACTOR, Map.of()))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        @DisplayName("a null value is dropped rather than written as the string \"null\"")
        void nullValueIsDropped() {
            Map<String, UUID> ids = new LinkedHashMap<>();
            ids.put("requestId", REQUEST);
            ids.put("absent", null);

            NotificationService.Notify notify = NotificationService.Notify.withIds(
                    RECIPIENT, NotificationCategory.FRIEND_REQUEST, ACTOR, "USER", ACTOR, ids);

            assertThat(notify.payloadJson()).doesNotContain("absent");
        }
    }

    @Nested
    @DisplayName("NotificationView.payloadOf")
    class ReadSide {

        @Test
        @DisplayName("round-trips the request id a client needs to accept or decline")
        void roundTripsTheRequestId() {
            // The end-to-end property. Without it the row can only link to a profile, and a client has to fetch
            // the whole incoming-request list to render a button that works.
            String written = NotificationService.Notify.withIds(
                    RECIPIENT, NotificationCategory.FRIEND_REQUEST, ACTOR, "USER", ACTOR,
                    Map.of("requestId", REQUEST)).payloadJson();

            var view = NotificationController.NotificationView.of(rowWith(written));

            assertThat(view.payload()).containsEntry("requestId", REQUEST.toString());
        }

        @Test
        @DisplayName("null payload stays null rather than becoming an empty map")
        void nullStaysNull() {
            assertThat(NotificationController.NotificationView.of(rowWith(null)).payload()).isNull();
        }

        @Test
        @DisplayName("a nested object is dropped, not passed through")
        void nestedValuesAreDropped() {
            // The containment property. A writer that ignored the ids-only contract and nested a post body here
            // produces a missing field rather than that body reaching a tray row which outlives the post.
            var view = NotificationController.NotificationView.of(
                    rowWith("{\"requestId\":\"" + REQUEST + "\",\"post\":{\"body\":\"leaked\"}}"));

            assertThat(view.payload()).containsOnlyKeys("requestId");
        }

        @Test
        @DisplayName("an array is dropped for the same reason")
        void arrayValuesAreDropped() {
            var view = NotificationController.NotificationView.of(
                    rowWith("{\"requestId\":\"" + REQUEST + "\",\"tags\":[\"a\",\"b\"]}"));

            assertThat(view.payload()).containsOnlyKeys("requestId");
        }

        @Test
        @DisplayName("a malformed payload costs that one field, not the whole page")
        void malformedPayloadDoesNotThrow() {
            // This runs once per row of a tray read. One unreadable value must not turn a page of twenty
            // notifications into a 500.
            var view = NotificationController.NotificationView.of(rowWith("{not json"));

            assertThat(view.payload()).isNull();
            assertThat(view.id()).isNotNull();
        }

        @Test
        @DisplayName("a non-object payload is dropped")
        void scalarPayloadIsDropped() {
            assertThat(NotificationController.NotificationView.of(rowWith("\"just a string\"")).payload())
                    .isNull();
        }
    }

    // ------------------------------------------------------------------ fixtures

    private static NotificationEntity rowWith(String payloadJson) {
        return new NotificationEntity(
                UUID.fromString("01998f43-3333-7c02-8bd4-9911aa22bb55"),
                RECIPIENT,
                NotificationCategory.FRIEND_REQUEST,
                ACTOR,
                "USER",
                ACTOR,
                payloadJson,
                NOW);
    }
}
