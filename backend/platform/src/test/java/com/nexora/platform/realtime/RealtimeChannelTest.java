package com.nexora.platform.realtime;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link RealtimeChannel}, which is the whole of the WebSocket gateway's namespace policy.
 *
 * <h2>What is actually being protected here</h2>
 * Not parsing. The reason this type is strict is that an <em>open</em> channel namespace is a covert broadcast
 * bus: two accounts that may not message each other could agree on any string, subscribe to it, and talk
 * through the gateway with no membership check anywhere — because there would be nothing to check membership
 * <em>of</em>. Every rejection below is a way that hole could be reopened by a small relaxation, so each one
 * is asserted rather than left to the implementation's shape.
 */
class RealtimeChannelTest {

    private static final UUID ID = UUID.fromString("018f5b7c-1234-7890-abcd-ef0123456789");

    @Nested
    @DisplayName("the four permitted namespaces")
    class Accepted {

        @Test
        void parsesAConversationChannel() {
            assertThat(RealtimeChannel.parse("conversation:" + ID))
                    .contains(new RealtimeChannel(RealtimeChannel.Kind.CONVERSATION, ID));
        }

        @Test
        void parsesAUserChannel() {
            assertThat(RealtimeChannel.parse("user:" + ID))
                    .contains(new RealtimeChannel(RealtimeChannel.Kind.USER, ID));
        }

        @Test
        void parsesAPresenceChannel() {
            assertThat(RealtimeChannel.parse("presence:" + ID))
                    .contains(new RealtimeChannel(RealtimeChannel.Kind.PRESENCE, ID));
        }

        /**
         * Parsed, even though {@code ChannelSubscriptionGuard} refuses every community subscription today.
         *
         * <p>The two are separate on purpose: the name is well-formed and the authorisation is unavailable
         * because the {@code communities} module does not exist. Conflating them — refusing to parse — would
         * mean a client got {@code 4400 malformed} for a name that is in the published protocol, and would
         * hide the real reason.
         */
        @Test
        void parsesACommunityChannelEvenThoughSubscribingToOneIsRefused() {
            assertThat(RealtimeChannel.parse("community:" + ID))
                    .contains(new RealtimeChannel(RealtimeChannel.Kind.COMMUNITY, ID));
        }

        @Test
        void roundTripsThroughItsWireName() {
            RealtimeChannel channel = RealtimeChannel.conversation(ID);
            assertThat(RealtimeChannel.parse(channel.name())).contains(channel);
        }

        @Test
        void namesAreLowerCaseAndColonSeparated() {
            assertThat(RealtimeChannel.conversation(ID).name()).isEqualTo("conversation:" + ID);
            assertThat(RealtimeChannel.user(ID).name()).isEqualTo("user:" + ID);
            assertThat(RealtimeChannel.presence(ID).name()).isEqualTo("presence:" + ID);
        }
    }

    @Nested
    @DisplayName("everything else is refused")
    class Refused {

        /**
         * An unknown prefix. This is the assertion that keeps the namespace closed: if it ever passes, any
         * string becomes a channel.
         */
        @ParameterizedTest
        @ValueSource(strings = {"chat", "room", "topic", "Conversation", "CONVERSATION", "conversations"})
        void refusesAnUnknownPrefix(String prefix) {
            assertThat(RealtimeChannel.parse(prefix + ":" + ID)).isEmpty();
        }

        /**
         * A non-UUID id. Every namespace is keyed by one, and accepting a free-form id would reopen the covert
         * channel through a permitted prefix — {@code conversation:lets-talk} is exactly as unguardable as
         * {@code chat:lets-talk}.
         */
        @ParameterizedTest
        @ValueSource(strings = {
                "conversation:not-a-uuid",
                "conversation:12345",
                "user:*",
                "user:all"
        })
        void refusesANonUuidId(String name) {
            assertThat(RealtimeChannel.parse(name)).isEmpty();
        }

        /**
         * A group of the wrong width.
         *
         * <p>This is the case this test found and the implementation did not originally handle.
         * {@code UUID.fromString} splits on {@code -} and parses each group as hex, so an eleven-character
         * final group is accepted and zero-extended into a <em>different</em> UUID than it appears to be. Not a
         * hole — everything downstream uses the parsed value and its canonical name — but an ambiguity, and one
         * channel with several spellings makes a client's own {@code SUBBED} echo disagree with what it sent.
         */
        @ParameterizedTest
        @ValueSource(strings = {
                "presence:018f5b7c-1234-7890-abcd-ef012345678",    // final group one short
                "presence:018f5b7c-1234-7890-abcd-ef01234567890",  // one too long
                "presence:18f5b7c-1234-7890-abcd-ef0123456789",    // first group one short
                "presence:018f5b7c12347890abcdef0123456789"        // no separators at all
        })
        void refusesANonCanonicalUuid(String name) {
            assertThat(RealtimeChannel.parse(name)).isEmpty();
        }

        /** Upper-case hex is a legitimate spelling and is accepted, normalised to canonical form. */
        @Test
        void acceptsUpperCaseHexAndNormalisesIt() {
            String upper = ID.toString().toUpperCase(java.util.Locale.ROOT);

            assertThat(RealtimeChannel.parse("presence:" + upper))
                    .contains(RealtimeChannel.presence(ID));
            assertThat(RealtimeChannel.parse("presence:" + upper))
                    .get()
                    .extracting(RealtimeChannel::name)
                    .isEqualTo("presence:" + ID);
        }

        /**
         * A second separator. Without this, {@code conversation:{id}:{anything}} would parse — and a
         * subscriber authorised for the conversation would be attached to a channel the publisher never
         * writes to, which reads as "realtime is broken" rather than as a rejected name.
         */
        @Test
        void refusesMoreThanOneSeparator() {
            assertThat(RealtimeChannel.parse("conversation:" + ID + ":extra")).isEmpty();
            assertThat(RealtimeChannel.parse("user:" + ID + ":" + ID)).isEmpty();
        }

        /**
         * The three shapes {@code String.split(":")} would quietly mishandle. Each is a real input a client can
         * send, and each produced an array the naive version indexed out of bounds or read as a one-element
         * result.
         */
        @Test
        void refusesAnEmptyPrefixIdOrSeparatorOnly() {
            assertThat(RealtimeChannel.parse(":" + ID)).as("no prefix").isEmpty();
            assertThat(RealtimeChannel.parse("conversation:")).as("no id").isEmpty();
            assertThat(RealtimeChannel.parse(":")).as("separator only").isEmpty();
            assertThat(RealtimeChannel.parse("conversation")).as("no separator").isEmpty();
        }

        @Test
        void refusesNullAndEmpty() {
            assertThat(RealtimeChannel.parse(null)).isEmpty();
            assertThat(RealtimeChannel.parse("")).isEmpty();
        }

        /** Returns empty rather than throwing, because the caller turns absence into a close code. */
        @Test
        void neverThrows() {
            for (String hostile : new String[]{"::::", "conversation:%s", "user:${id}", "\u0000", "  "}) {
                assertThat(RealtimeChannel.parse(hostile)).isEmpty();
            }
        }
    }

    @Nested
    @DisplayName("the bus topic")
    class Topic {

        /**
         * Publisher and subscriber derive the Redis topic from one function, so they cannot disagree. A
         * mismatch here is the failure with no error anywhere: the publish succeeds, the subscription is
         * healthy, and nothing is ever delivered.
         */
        @Test
        void isVersionedAndPrefixed() {
            assertThat(RealtimeBus.topic(RealtimeChannel.conversation(ID).name()))
                    .isEqualTo("nexora:v1:ws:conversation:" + ID);
        }

        @Test
        void thePatternMatchesEveryTopic() {
            assertThat(RealtimeBus.topicPattern()).isEqualTo("nexora:v1:ws:*");
            assertThat(RealtimeBus.topic("user:" + ID))
                    .startsWith(RealtimeBus.topicPattern().replace("*", ""));
        }
    }
}
