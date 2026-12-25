import { describe, expect, it } from 'vitest';
import { confirmedStoryPollVote, readStoryPoll } from './story-poll-receipt';
import type { StoryPollResults } from './types';

const options = ['First', 'Second'];
const hidden = { options, canVote: true, viewerVote: null, counts: null, totalVotes: null };
const vote = { options, canVote: false, viewerVote: 1, counts: [0, 1], totalVotes: 1 };

describe('viewer-specific story poll receipt', () => {
  it('preserves undisclosed counts instead of inventing zero', () => {
    expect(readStoryPoll(hidden, options, false)).toEqual(hidden);
    expect(readStoryPoll({ options, canVote: false }, options, false)).toEqual({
      ...hidden,
      canVote: false,
    });
  });
  it('allows exact zero count only for author', () => {
    const tally = { options, canVote: false, counts: [0, 0], totalVotes: 0, viewerVote: null };
    expect(readStoryPoll(tally, options, true)).toEqual(tally);
    expect(readStoryPoll(tally, options, false)).toBeNull();
  });
  it('acknowledges exact own answer and real tally', () => {
    expect(confirmedStoryPollVote(vote, options, 1)).toEqual(vote);
    expect(confirmedStoryPollVote(vote, options, 0)).toBeNull();
    expect(confirmedStoryPollVote(hidden, options, 1)).toBeNull();
  });
  it.each([
    { ...vote, counts: [1] },
    { ...vote, counts: [0, 0], totalVotes: 0 },
    { ...vote, counts: [0, 1], totalVotes: 2 },
    { ...vote, counts: [-1, 2] },
    { ...vote, counts: [0, 1.5] },
    { ...vote, viewerVote: 2 },
    { ...vote, options: ['Other', 'Second'] },
    { ...vote, canVote: true },
    { ...vote, totalVotes: null },
    { ...hidden, counts: [0, 0], totalVotes: 0 },
  ])('rejects contradictory or unauthorized tally %j', (malformed: StoryPollResults) => {
    expect(readStoryPoll(malformed, options, false)).toBeNull();
  });
});
