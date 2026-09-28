package com.nexora.posts.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PollView;
import com.nexora.posts.infrastructure.PollOptionRepository;
import com.nexora.posts.infrastructure.PollRepository;
import com.nexora.posts.infrastructure.PollVoteRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

/**
 * The vote and withdraw responses report the poll as stored after the write, not as it was loaded before it.
 *
 * <p>The counters move through native {@code UPDATE}s, so the entity loaded under the lock is stale by the time
 * the response is built. {@code smoke-growth.sh} caught a first vote answering {@code totalVotes: 0}; this pins
 * the fix — the service re-reads the poll — without a database, by having the lock read and the re-read return
 * different rows.
 */
class PollVoteResponseTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID VOTER = Uuid7.generate();

    private final PollRepository polls = Mockito.mock(PollRepository.class);
    private final PollOptionRepository options = Mockito.mock(PollOptionRepository.class);
    private final PollVoteRepository votes = Mockito.mock(PollVoteRepository.class);
    private final PostRepository posts = Mockito.mock(PostRepository.class);
    private final PollService service = new PollService(polls, options, votes, posts,
            Mockito.mock(PostVisibility.class), PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC));

    private final PostEntity post = PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.POLL, "Pick one",
            Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    private final UUID pollId = Uuid7.generate();
    private final PollOptionEntity red = PollOptionEntity.of(Uuid7.generate(), pollId, "Red", 0);

    @Test
    @DisplayName("a first vote answers with the headcount the database now holds")
    void firstVoteReportsTheStoredTotal() {
        PollEntity beforeWrite = PollEntity.open(pollId, post.getId(), null, false, NOW.plus(Duration.ofDays(1)), NOW);
        PollEntity afterWrite = PollEntity.open(pollId, post.getId(), null, false, NOW.plus(Duration.ofDays(1)), NOW);
        afterWrite.recordVoter();
        stub(beforeWrite, afterWrite);
        when(votes.findOptionIdsFor(pollId, VOTER)).thenReturn(List.of()).thenReturn(List.of(red.getId()));

        PollView view = service.vote(voter(), post.getId(), pollId, List.of(red.getId()));

        assertThat(view.totalVotes()).isEqualTo(1);
        assertThat(view.viewerOptionIds()).containsExactly(red.getId());
    }

    @Test
    @DisplayName("a withdrawal answers with the headcount the database now holds")
    void withdrawalReportsTheStoredTotal() {
        PollEntity beforeWrite = PollEntity.open(pollId, post.getId(), null, false, NOW.plus(Duration.ofDays(1)), NOW);
        beforeWrite.recordVoter();
        PollEntity afterWrite = PollEntity.open(pollId, post.getId(), null, false, NOW.plus(Duration.ofDays(1)), NOW);
        stub(beforeWrite, afterWrite);
        when(votes.findOptionIdsFor(pollId, VOTER)).thenReturn(List.of(red.getId()));

        PollView view = service.withdraw(voter(), post.getId(), pollId);

        assertThat(view.totalVotes()).isZero();
        assertThat(view.viewerOptionIds()).isEmpty();
    }

    private void stub(PollEntity lockedRead, PollEntity freshRead) {
        when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
        when(polls.findByIdForUpdate(pollId)).thenReturn(Optional.of(lockedRead));
        when(polls.findById(pollId)).thenReturn(Optional.of(freshRead));
        when(options.belongsToPoll(red.getId(), pollId)).thenReturn(true);
        when(options.findByPollIdOrdered(pollId)).thenReturn(List.of(red));
        when(options.adjustVoteCount(any(), anyInt())).thenReturn(1);
        when(polls.adjustTotalVotes(eq(pollId), anyInt())).thenReturn(1);
    }

    private static NexoraPrincipal voter() {
        return new NexoraPrincipal(VOTER, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
