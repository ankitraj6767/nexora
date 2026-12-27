import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PollCard } from './poll-card-test-fixture';
import { readPollSummary } from './poll-read';
import { checkedOwnContent } from './own-post-list';
import { checkedPost } from './[postId]/insights-receipt';
const id = '00000000-0000-4000-8000-000000000001',
  owner = '00000000-0000-4000-8000-000000000002';
const a = '00000000-0000-4000-8000-000000000003',
  b = '00000000-0000-4000-8000-000000000004';
const poll = {
  id: '00000000-0000-4000-8000-000000000005',
  question: 'Synthetic question',
  multipleChoice: false,
  closesAt: '2026-12-26T12:00:00.123456789Z',
  closed: false,
  totalVotes: 7,
  resultsVisible: false,
  canVote: true,
  viewerOptionIds: [],
  options: [
    { id: a, label: 'First', voteCount: null },
    { id: b, label: 'Second' },
  ],
};
const post = {
  id,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  audience: 'PRIVATE',
  body: null,
  kind: 'POLL',
  createdAt: '2026-12-25T12:00:00.123456789Z',
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  media: [],
  poll,
};
it('projects only current readable poll metadata; withheld option counts never become zero', () => {
  const saved = readPollSummary(post);
  expect(saved).toEqual({
    status: 'ready',
    summary: {
      question: poll.question,
      multipleChoice: false,
      closesAt: poll.closesAt,
      closed: false,
      totalVotes: 7,
      resultsVisible: false,
      options: [{ label: 'First' }, { label: 'Second' }],
    },
  });
  expect(checkedOwnContent([post], owner, false)?.[0]?.poll).toEqual(saved);
  expect(checkedPost(post, id)?.poll).toEqual(saved);
  expect(checkedOwnContent([post], id, false)).toBeNull();
  expect(checkedPost(post, owner)).toBeNull();
  if (!saved) throw Error('synthetic poll');
  const html = renderToStaticMarkup(createElement(PollCard, { poll: saved }));
  expect(html).toContain('Synthetic question');
  expect(html).toContain('Option vote counts are withheld');
  expect(html).toContain('7 voters');
  expect(html).not.toContain('0 votes');
  expect(html).not.toContain(a);
  expect(html).not.toContain('type="radio"');
});
it('closed genuine zero counts are explicit and multiple-choice distinct voters are not summed', () => {
  const zero = readPollSummary({
    ...post,
    poll: {
      ...poll,
      closed: true,
      canVote: false,
      resultsVisible: true,
      totalVotes: 0,
      options: [
        { id: a, label: 'First', voteCount: 0 },
        { id: b, label: 'Second', voteCount: 0 },
      ],
    },
  });
  expect(zero?.status).toBe('ready');
  if (!zero) throw Error('synthetic poll');
  expect(renderToStaticMarkup(createElement(PollCard, { poll: zero }))).toContain('0 votes');
  const multi = readPollSummary({
    ...post,
    poll: {
      ...poll,
      multipleChoice: true,
      viewerOptionIds: [a, b],
      resultsVisible: true,
      options: [
        { id: a, label: 'First', voteCount: 6 },
        { id: b, label: 'Second', voteCount: 5 },
      ],
    },
  });
  expect(multi).toMatchObject({
    status: 'ready',
    summary: { totalVotes: 7, options: [{ count: 6 }, { count: 5 }] },
  });
  expect(JSON.stringify(multi)).not.toContain(a);
});
it.each([
  { kind: 'POLL', poll: null },
  { kind: 'TEXT', poll },
  {
    ...post,
    poll: {
      ...poll,
      options: [
        { id: a, label: 'First', voteCount: 0 },
        { id: b, label: 'Second' },
      ],
    },
  },
  { ...post, poll: { ...poll, resultsVisible: true } },
  { ...post, poll: { ...poll, viewerOptionIds: [id], resultsVisible: true } },
  { ...post, poll: { ...poll, closed: true, canVote: true, resultsVisible: true } },
  {
    ...post,
    poll: {
      ...poll,
      closed: true,
      canVote: false,
      resultsVisible: true,
      options: [
        { id: a, label: 'First', voteCount: 8 },
        { id: b, label: 'Second', voteCount: 0 },
      ],
    },
  },
  {
    ...post,
    poll: {
      ...poll,
      options: [
        { id: a, label: 'First' },
        { id: a, label: 'Second' },
      ],
    },
  },
])('malformed or out-of-scope poll receipt never displays counts/options', (value) => {
  const result = readPollSummary(value);
  expect(result).toEqual({ status: 'unavailable' });
  if (!result) throw Error('synthetic poll');
  const html = renderToStaticMarkup(createElement(PollCard, { poll: result }));
  expect(html).toContain('Poll details could not be confirmed');
  expect(html).not.toContain('Synthetic question');
  expect(html).not.toContain('First');
});
it('an ordinary no-poll post does not invent a poll', () => {
  expect(readPollSummary({ ...post, kind: 'TEXT', poll: undefined })).toBeUndefined();
});
