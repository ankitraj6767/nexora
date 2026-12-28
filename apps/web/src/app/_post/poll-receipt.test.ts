import { expect, it } from 'vitest';
import { exactPoll, pollSourceMatchesBaseline, validBallot } from './poll-receipt';
import type { PollView } from '@/lib/types';
const id = '0191bedb-95c0-7000-8000-000000000001';
const a = '0191bedb-95c0-7000-8000-000000000002';
const b = '0191bedb-95c0-7000-8000-000000000003';
const hidden: PollView = {
  id,
  question: 'Fixture',
  multipleChoice: true,
  closesAt: '2027-01-01T00:00:00Z',
  closed: false,
  canVote: true,
  resultsVisible: false,
  totalVotes: 2,
  options: [
    { id: a, label: 'A' },
    { id: b, label: 'B' },
  ],
  viewerOptionIds: [],
};
const voted: PollView = {
  ...hidden,
  resultsVisible: true,
  totalVotes: 3,
  options: [
    { id: a, label: 'A', voteCount: 3 },
    { id: b, label: 'B', voteCount: 2 },
  ],
  viewerOptionIds: [a, b],
};
it('withheld counts stay absent, and a full multi-choice ballot is exact as a set', () => {
  expect(exactPoll(hidden, id, [])).toEqual(hidden);
  expect(exactPoll(voted, id, [b, a])).toEqual(voted);
  expect(exactPoll(voted, id, [a])).toBeNull();
  expect(exactPoll(voted, id, [a, a])).toBeNull();
  expect(exactPoll(voted, b, [a, b])).toBeNull();
});
it.each([
  { ...hidden, viewerOptionIds: undefined },
  {
    ...hidden,
    options: [
      { id: a, label: 'A', voteCount: 0 },
      { id: b, label: 'B' },
    ],
  },
  { ...voted, resultsVisible: false },
  { ...voted, multipleChoice: false },
  { ...voted, viewerOptionIds: [a, a] },
  { ...voted, viewerOptionIds: [id] },
  {
    ...voted,
    options: [
      { id: a, label: 'A', voteCount: 0 },
      { id: b, label: 'B', voteCount: 2 },
    ],
  },
  {
    ...voted,
    options: [
      { id: a, label: 'A', voteCount: 4 },
      { id: b, label: 'B', voteCount: 2 },
    ],
  },
  { ...voted, closed: true, canVote: true },
  { ...hidden, totalVotes: -1 },
])('malformed or contradictory current poll is unavailable %j', (value) =>
  expect(exactPoll(value, id)).toBeNull(),
);
it('native closure may reveal results even without own vote', () => {
  const closed = {
    ...hidden,
    closed: true,
    canVote: false,
    resultsVisible: true,
    options: [
      { id: a, label: 'A', voteCount: 1 },
      { id: b, label: 'B', voteCount: 1 },
    ],
  };
  expect(exactPoll(closed, id, [])).toEqual(closed);
});
it('equivalent source even with fresh aggregate counts is still the prior own ballot; closure or own change is not', () => {
  expect(pollSourceMatchesBaseline({ ...hidden, totalVotes: 3 }, hidden)).toBe(true);
  expect(pollSourceMatchesBaseline({ ...voted, viewerOptionIds: [b, a] }, voted)).toBe(true);
  expect(pollSourceMatchesBaseline(voted, hidden)).toBe(false);
  expect(pollSourceMatchesBaseline({ ...hidden, closed: true, canVote: false }, hidden)).toBe(
    false,
  );
  expect(pollSourceMatchesBaseline({ ...hidden, question: 'Different' }, hidden)).toBe(false);
});
it('never sanitizes a wrong or duplicate desired ballot into an actual write', () => {
  expect(validBallot([a, a], false)).toBe(false);
  expect(validBallot([a, 'bad'], false)).toBe(false);
  expect(validBallot([], false)).toBe(false);
  expect(validBallot([], true)).toBe(true);
});
