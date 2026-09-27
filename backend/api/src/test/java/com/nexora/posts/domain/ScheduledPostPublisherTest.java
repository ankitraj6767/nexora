package com.nexora.posts.domain;

import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Duration;
import java.util.List;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The publisher's pass structure: batches until the queue is drained, and — when a batch fails as a whole — post
 * by post, so one post that cannot be published does not hold up every post due after it.
 */
class ScheduledPostPublisherTest {

    private final PostService posts = Mockito.mock(PostService.class);
    @SuppressWarnings("unchecked")
    private final ObjectProvider<MeterRegistry> meters = Mockito.mock(ObjectProvider.class);
    private final PostSchedulingProperties properties = new PostSchedulingProperties(true, Duration.ofMinutes(5),
            Duration.ofDays(90), 100, 3, Duration.ofMinutes(15));
    private final ScheduledPostPublisher publisher = new ScheduledPostPublisher(posts, properties, meters);

    @Test
    @DisplayName("a short batch means the queue is drained, so the pass stops")
    void stopsWhenABatchIsShort() {
        when(posts.publishDueScheduled(3)).thenReturn(new PostService.PublishOutcome(2, 2));

        publisher.publishDue();

        verify(posts, times(1)).publishDueScheduled(3);
        verify(posts, never()).dueScheduledIds(anyInt());
    }

    @Test
    @DisplayName("full batches keep the pass going until one comes back short")
    void keepsGoingWhileBatchesAreFull() {
        when(posts.publishDueScheduled(3))
                .thenReturn(new PostService.PublishOutcome(3, 3))
                .thenReturn(new PostService.PublishOutcome(3, 3))
                .thenReturn(new PostService.PublishOutcome(1, 1));

        publisher.publishDue();

        verify(posts, times(3)).publishDueScheduled(3);
    }

    @Test
    @DisplayName("a failed batch is retried post by post, and only the failing post is deferred")
    void isolatesThePostThatFails() {
        UUID first = UUID.randomUUID();
        UUID poison = UUID.randomUUID();
        UUID third = UUID.randomUUID();
        when(posts.publishDueScheduled(3)).thenThrow(new IllegalStateException("outbox insert failed"));
        when(posts.dueScheduledIds(3)).thenReturn(List.of(first, poison, third));
        when(posts.publishDueOne(first)).thenReturn(true);
        when(posts.publishDueOne(poison)).thenThrow(new IllegalStateException("still failing"));
        when(posts.publishDueOne(third)).thenReturn(true);

        publisher.publishDue();

        verify(posts).publishDueOne(first);
        verify(posts).publishDueOne(third);
        verify(posts).deferAfterFailure(poison);
        verify(posts, never()).deferAfterFailure(first);
        verify(posts, never()).deferAfterFailure(third);
    }

    @Test
    @DisplayName("a failure to defer is contained too: the scheduler thread never dies")
    void neverThrows() {
        UUID poison = UUID.randomUUID();
        when(posts.publishDueScheduled(3)).thenThrow(new IllegalStateException("batch"));
        when(posts.dueScheduledIds(3)).thenReturn(List.of(poison));
        when(posts.publishDueOne(any())).thenThrow(new IllegalStateException("post"));
        Mockito.doThrow(new IllegalStateException("defer")).when(posts).deferAfterFailure(poison);

        publisher.publishDue();

        verify(posts).deferAfterFailure(poison);
    }
}
