import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { createPost } from './actions';
import { checkedPollDraft, finalizedPoll, exactPollReceipt, pollOptionsLimit } from './poll-draft';
import { checkedDraft, createDraft, readDraft, saveDraft } from './draft-storage';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const user = '00000000-0000-4000-8000-000000000001';
const page = '00000000-0000-4000-8000-000000000002';
const post = '00000000-0000-4000-8000-000000000003';
const poll = {
  question: 'Synthetic question',
  options: ['One', 'Two'],
  multipleChoice: true,
  durationSeconds: 300,
};
const wire = {
  id: post,
  isOwn: true,
  authorId: user,
  audience: 'PRIVATE',
  state: 'PUBLISHED',
  body: null,
  kind: 'POLL',
  createdAt: '2026-12-25T12:00:00.123456789Z',
  poll: {
    id: '00000000-0000-4000-8000-000000000004',
    question: poll.question,
    multipleChoice: true,
    closesAt: '2026-12-25T12:05:00.123456789Z',
    options: [
      { id: '00000000-0000-4000-8000-000000000005', label: 'One' },
      { id: '00000000-0000-4000-8000-000000000006', label: 'Two' },
    ],
  },
};
function form(p = poll, overrides: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    draftOwner: user,
    publicationIdentity: 'personal',
    publicationIntent: 'now',
    audience: 'PRIVATE',
    ...overrides,
  }))
    data.set(key, value);
  data.append('pollDraft', JSON.stringify(p));
  return data;
}
const config = { pollOptionsMax: 6 };
const profile = { isSelf: true, userId: user };
beforeEach(() => vi.resetAllMocks());
it('bounded incomplete draft retains current options; finalized native content normalized and duplicate labels refused', () => {
  expect(checkedPollDraft({ ...poll, options: ['', ''] })).not.toBeNull();
  expect(finalizedPoll({ ...poll, options: ['', ''] }, 6)).toBeNull();
  expect(finalizedPoll({ ...poll, options: [' One ', 'one'] }, 6)).toBeNull();
  expect(
    finalizedPoll({ ...poll, question: '  Synthetic question ', options: [' One ', 'Two '] }, 6),
  ).toEqual(poll);
  expect(finalizedPoll({ ...poll, options: Array(13).fill('x') }, 12)).toBeNull();
  expect(finalizedPoll(poll, 1)).toBeNull();
  expect(pollOptionsLimit({ pollOptionsMax: '6' })).toBe(0);
});
it('poll-only personal native201 and exact order, no media or schedule', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(wire);
  expect(await createPost({}, form())).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { audience: 'PRIVATE', poll },
  });
});
it('page poll uses existing native page identity without personal audience', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({
      ...wire,
      authorId: null,
      authorPage: { pageId: page },
      audience: 'PUBLIC',
    });
  expect(
    await createPost({}, form(poll, { publicationIdentity: 'page', authorPageId: page })),
  ).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { authorPageId: page, poll },
  });
});
it('invalid, media, scheduling and duplicate hidden form fields refused before any network', async () => {
  const bad = form({ ...poll, options: ['One', 'one'] });
  expect((await createPost({}, bad)).error).toBeTruthy();
  const media = form();
  media.append('mediaAssetIds', page);
  media.append('mediaCursor:' + page, '');
  expect((await createPost({}, media)).error).toContain('without media');
  const schedule = form(poll, {
    publicationIntent: 'later',
    scheduledFor: '2040-12-25T12:00:00.000Z',
  });
  expect((await createPost({}, schedule)).error).toContain('published now');
  const duplicate = form();
  duplicate.append('pollDraft', JSON.stringify(poll));
  expect((await createPost({}, duplicate)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it('actual option cap confirmed before any write', async () => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce({ pollOptionsMax: 2 });
  expect(
    (await createPost({}, form({ ...poll, options: ['One', 'Two', 'Three'] }))).error,
  ).toContain('option limit');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...wire, kind: 'TEXT' },
  { ...wire, poll: null },
  { ...wire, poll: { ...wire.poll, question: 'Other' } },
  { ...wire, poll: { ...wire.poll, multipleChoice: false } },
  { ...wire, poll: { ...wire.poll, options: [...wire.poll.options].reverse() } },
  { ...wire, poll: { ...wire.poll, closesAt: '2026-12-25T12:05:00.123456788Z' } },
  { ...wire, poll: { ...wire.poll, closesAt: '2026-12-25T12:10:00.123456789Z' } },
])('malformed or changed poll receipt never acknowledges/replays', async (response) => {
  expect(exactPollReceipt(response, poll)).toBe(false);
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(response);
  const result = await createPost({}, form());
  expect(result.unconfirmed).toBe(true);
  expect(result.createdId).toBeUndefined();
  expect(await createPost(result, form())).toEqual(result);
  expect(api).toHaveBeenCalledTimes(3);
});
it('minimal owner storage preserves incomplete poll fields and uncertain marker, disallows conflicting media/schedule', () => {
  const draft = createDraft('', 'PRIVATE', '', false, '', [], true, {
    ...poll,
    options: ['One', ''],
  });
  const storage = {
    getItem: vi.fn().mockReturnValue(JSON.stringify(draft)),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  expect(saveDraft(storage, 'synthetic', draft)).toBe(true);
  expect(readDraft(storage, 'synthetic')).toEqual({ status: 'ready', draft });
  expect(checkedDraft({ ...draft, scheduling: true })).toBeNull();
  expect(checkedDraft({ ...draft, media: [{ assetId: post, kind: 'IMAGE' }] })).toBeNull();
  expect(storage.removeItem).not.toHaveBeenCalled();
});

it.each([
  ['2026-12-25T12:00:00.123457Z', '2026-12-25T12:05:00.123456789Z'],
  ['2026-12-25T12:00:00.123456Z', '2026-12-25T12:05:00.123456499Z'],
  ['2026-12-25T12:00:01Z', '2026-12-25T12:05:00.999999500Z'],
])(
  'exact current native canonical createdAt with managed close confirms durable duration (%s → %s)',
  async (createdAt, closesAt) => {
    const response = { ...wire, createdAt, poll: { ...wire.poll, closesAt } };
    expect(exactPollReceipt(response, poll)).toBe(true);
    vi.mocked(api)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(config)
      .mockResolvedValueOnce(response);
    expect(await createPost({}, form())).toEqual({ createdId: post });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it.each([
  ['2026-12-25T12:00:00.123457Z', '2026-12-25T12:05:00.123456499Z'],
  ['2026-12-25T12:00:00.123456Z', '2026-12-25T12:05:00.123456500Z'],
  ['2026-12-25T12:00:01Z', '2026-12-25T12:05:00.999999499Z'],
  ['2026-12-25T12:00:00.123457Z', '2026-12-25T12:05:00.123458Z'],
])(
  'wrong adjacent durable microsecond never confirms or replays (%s → %s)',
  async (createdAt, closesAt) => {
    const response = { ...wire, createdAt, poll: { ...wire.poll, closesAt } };
    expect(exactPollReceipt(response, poll)).toBe(false);
    vi.mocked(api)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(config)
      .mockResolvedValueOnce(response);
    const state = await createPost({}, form());
    expect(state.unconfirmed).toBe(true);
    expect(await createPost(state, form())).toEqual(state);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
