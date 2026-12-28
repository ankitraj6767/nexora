import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedOwnContent, readOwnContent } from './own-post-list';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const page = '00000000-0000-4000-8000-000000000003';
const date = '2026-12-25T00:00:00Z';
const published = {
  id,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  body: 'Synthetic caption',
  audience: 'PRIVATE',
  createdAt: date,
  reactionCount: 2,
  commentCount: 1,
  shareCount: 0,
};
beforeEach(() => vi.resetAllMocks());
it('exact scoped published list native200 and real media-only caption, safe known delete scope', async () => {
  vi.mocked(api).mockResolvedValue([published, { ...published, id: page, body: null }]);
  const result = await readOwnContent(owner, false);
  expect(result.status).toBe('ready');
  if (result.status === 'ready') {
    expect(result.rows[0]?.canDelete).toBe(true);
    expect(result.rows[0]?.body).toBe('Synthetic caption');
    expect(result.rows[1]?.body).toBe('');
  }
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/posts/mine?limit=30', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('page operator identity deliberately withheld including unavailable publishing page; no invented personal delete scope', () => {
  const known = checkedOwnContent(
    [{ ...published, authorId: null, authorPage: { pageId: page, name: 'Synthetic page' } }],
    owner,
    false,
  );
  expect(known?.[0]?.authorPage).toEqual({ pageId: page, name: 'Synthetic page' });
  expect(known?.[0]?.canDelete).toBe(true);
  const missing = checkedOwnContent([{ ...published, authorId: null }], owner, false);
  expect(missing?.[0]?.pageUnavailable).toBe(true);
  expect(missing?.[0]?.canDelete).toBe(false);
  expect(
    checkedOwnContent(
      [{ ...published, authorPage: { pageId: page, name: 'Synthetic page' } }],
      owner,
      false,
    ),
  ).toBeNull();
});
it('pending list must own exact community approval state, never delete or masquerade published', async () => {
  const pending = {
    ...published,
    communityId: page,
    state: 'PENDING_APPROVAL',
    pendingApproval: true,
  };
  vi.mocked(api).mockResolvedValue([pending]);
  const result = await readOwnContent(owner, true);
  expect(result.status).toBe('ready');
  if (result.status === 'ready') expect(result.rows[0]?.canDelete).toBe(false);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/posts/mine/pending?limit=25', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(checkedOwnContent([pending], owner, false)).toBeNull();
  expect(checkedOwnContent([{ ...pending, communityId: null }], owner, true)).toBeNull();
});
it.each(
  [
    null,
    [{ ...published, isOwn: false }],
    [{ ...published, authorId: page }],
    [{ ...published, state: 'SCHEDULED' }],
    [{ ...published, pendingApproval: true }],
    [{ ...published, archivedAt: date }],
    [{ ...published, createdAt: 'invalid' }],
    [{ ...published, reactionCount: -1 }],
    [{ ...published, audience: 'UNKNOWN' }],
    [published, published],
  ].map((raw) => ({ raw })),
)('malformed/wrong actor/state/count receipt is unavailable %j', async ({ raw }) => {
  vi.mocked(api).mockResolvedValue(raw);
  expect(await readOwnContent(owner, false)).toEqual({ status: 'unavailable' });
});
it('native permission refusal distinct from actual empty and transport unknown; malformed current owner no request', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    )
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('offline'));
  expect(await readOwnContent(owner, false)).toEqual({ status: 'denied' });
  expect(await readOwnContent(owner, false)).toEqual({ status: 'ready', rows: [] });
  expect(await readOwnContent(owner, false)).toEqual({ status: 'unavailable' });
  expect(await readOwnContent(undefined, false)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(3);
});

it('archive control requires exact personal published snapshot and never page/community/unknown media', () => {
  const personal = { ...published, kind: 'TEXT', media: [] };
  const ok = checkedOwnContent([personal], owner, false)?.[0];
  expect(ok?.archiveTarget).toMatchObject({
    postId: id,
    authorId: owner,
    audience: 'PRIVATE',
    archivedAt: null,
    mediaIds: [],
  });
  expect(
    checkedOwnContent([{ ...personal, communityId: page }], owner, false)?.[0]?.archiveTarget,
  ).toBeUndefined();
  expect(
    checkedOwnContent(
      [{ ...personal, authorId: null, authorPage: { pageId: page, name: 'Synthetic page' } }],
      owner,
      false,
    )?.[0]?.archiveTarget,
  ).toBeUndefined();
  expect(checkedOwnContent([published], owner, false)?.[0]?.archiveTarget).toBeUndefined();
});

it('own list projects exact stored privacy setting without operator identity or default inference', () => {
  const personal = { ...published, replySettings: 'FRIENDS', allowReshare: false };
  expect(checkedOwnContent([personal], owner, false)?.[0]?.privacyLabel).toBe(
    'Reply setting: Friends. Reshare setting: Not allowed.',
  );
  const pageRow = checkedOwnContent(
    [{ ...personal, authorId: null, authorPage: { pageId: page, name: 'Synthetic page' } }],
    owner,
    false,
  )?.[0];
  expect(pageRow?.privacyLabel).toContain('Legacy account-relationship setting');
  expect(pageRow).not.toHaveProperty('authorId');
  expect(pageRow?.mediaLabel).toBe('Media summary unavailable.');
  expect(checkedOwnContent([published], owner, false)?.[0]?.privacyLabel).toBe(
    'Reply and reshare settings unavailable.',
  );
});

it('published and held own list media summaries use only native returned rows without raw IDs or signed URLs', () => {
  const media = [
    {
      id: page,
      kind: 'VIDEO',
      status: 'READY',
      renditions: [{ url: 'https://synthetic.example/never-used' }],
    },
  ];
  const own = checkedOwnContent([{ ...published, body: null, media }], owner, false)?.[0];
  expect(own?.mediaLabel).toBe('Media returned: 1 · Ready: 1');
  expect(own?.body).toBe('');
  expect(JSON.stringify(own)).not.toContain('synthetic.example');
  const held = checkedOwnContent(
    [
      {
        ...published,
        state: 'PENDING_APPROVAL',
        pendingApproval: true,
        communityId: page,
        media: [],
      },
    ],
    owner,
    true,
  )?.[0];
  expect(held?.mediaLabel).toBe('No media returned.');
});
