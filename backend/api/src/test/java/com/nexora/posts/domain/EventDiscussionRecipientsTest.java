package com.nexora.posts.domain;

import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;

/** Who hears about a new event discussion entry: host and co-hosts, never the author, each once, bounded. */
@DisplayName("event discussion: notification recipients")
class EventDiscussionRecipientsTest {

    private final UUID host = Uuid7.generate();
    private final UUID cohost = Uuid7.generate();
    private final UUID guest = Uuid7.generate();

    @Test
    @DisplayName("a guest's entry tells the host and every co-host, host first")
    void guestPosts() {
        assertThat(EventDiscussionService.recipients(List.of(host, cohost), guest)).containsExactly(host, cohost);
    }

    @Test
    @DisplayName("the host posting tells only the co-hosts; a co-host posting tells the host and the others")
    void neverTheAuthor() {
        UUID second = Uuid7.generate();
        assertThat(EventDiscussionService.recipients(List.of(host, cohost, second), host))
                .containsExactly(cohost, second);
        assertThat(EventDiscussionService.recipients(List.of(host, cohost, second), cohost))
                .containsExactly(host, second);
    }

    @Test
    @DisplayName("a sole host posting in their own thread tells nobody")
    void soleHost() {
        assertThat(EventDiscussionService.recipients(List.of(host), host)).isEmpty();
        assertThat(EventDiscussionService.recipients(List.of(), guest)).isEmpty();
        assertThat(EventDiscussionService.recipients(null, guest)).isEmpty();
    }

    @Test
    @DisplayName("duplicates and nulls are dropped, and the list is bounded")
    void dedupedAndBounded() {
        List<UUID> withNull = new ArrayList<>(List.of(host, host, cohost));
        withNull.add(null);
        assertThat(EventDiscussionService.recipients(withNull, guest)).containsExactly(host, cohost);

        List<UUID> many = IntStream.range(0, 40).mapToObj(i -> Uuid7.generate()).toList();
        assertThat(EventDiscussionService.recipients(many, guest))
                .hasSize(EventDiscussionService.MAX_HOSTS_NOTIFIED);
    }
}
