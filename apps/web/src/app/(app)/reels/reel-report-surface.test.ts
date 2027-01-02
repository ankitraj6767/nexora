import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ShortVideoView } from '@/lib/types';
import { normaliseTag, tagPath } from '@/lib/hashtags';

const author = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const reel = '33333333-3333-4333-8333-333333333333';
const post = '44444444-4444-4444-8444-444444444444';
const reason = { reason: 'SPAM', isCatchAll: false };
const fixture: ShortVideoView = {
  id: reel,
  postId: post,
  authorId: author,
  authorHandle: 'fixture',
  authorDisplayName: 'Fixture',
  viewerFollowsAuthor: false,
  media: { id: '55555555-5555-4555-8555-555555555555', kind: 'VIDEO', status: 'READY' },
  audience: 'PUBLIC',
  completionCount: 0,
  viewerBookmarked: false,
  durationMs: 4000,
  hashtags: [],
  caption: 'Disposable reel',
  createdAt: '2026-12-25T12:00:00Z',
  viewCount: 0,
  reactionCount: 0,
  commentCount: 0,
};

const code = ts.transpileModule(readFileSync(new URL('./ReelCard.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;

function render(viewerId?: string, hashtags: string[] = [], viewerBookmarked = false) {
  const reports: unknown[] = [],
    links: unknown[] = [],
    spans: unknown[] = [],
    saves: unknown[] = [],
    reactions: unknown[] = [];
  function linkMarker() {
    return null;
  }
  function reportMarker() {
    return null;
  }
  function saveMarker() {
    return null;
  }
  function reactionMarker() {
    return null;
  }
  const jsx = (type: unknown, props: unknown, key?: string) => {
    if (type === reactionMarker) reactions.push({ props, key });
    if (type === saveMarker) saves.push({ props, key });
    if (type === reportMarker) reports.push(props);
    if (type === linkMarker) links.push(props);
    if (type === 'span') spans.push(props);
    return { type, props };
  };
  const deps: Record<string, unknown> = {
    react: {
      useEffect: vi.fn(),
      useRef: (current: unknown) => ({ current }),
      useState: (initial: unknown) => [initial, vi.fn()],
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'next/link': { default: linkMarker },
    '@/lib/hashtags': { normaliseTag, tagPath },
    './ReelComments': {},
    './ReelReaction': { ReelReaction: reactionMarker },
    '@/app/(public)/p/[postId]/SaveButton': { SaveButton: saveMarker },
    '@/lib/format': { compactCount: String, relativeTime: String },
    '../Avatar': {},
    '../ReportDialog': { ReportDialog: reportMarker },
    '../shortvideo-actions': { recordWatch: vi.fn() },
    '../VideoPlayer': {},
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const exports = {} as typeof import('./ReelCard');
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected reel fixture dependency ' + key);
    return deps[key];
  });
  exports.ReelCard({
    video: { ...fixture, hashtags, viewerBookmarked },
    viewerId,
    reportOptions: [reason],
  });
  return { reports, links, spans, saves, reactions };
}

it('offers current non-own viewers exact visible reel ID (not companion post ID), and never own or unidentified viewers', () => {
  expect(render(viewer).reports).toEqual([
    {
      targetType: 'SHORT_VIDEO',
      targetId: reel,
      expectedViewerId: viewer,
      targetLabel: 'reportHistory.reelTarget',
      sourceSurface: 'REELS',
      reasons: [reason],
      compact: true,
    },
  ]);
  expect(render(author).reports).toEqual([]);
  expect(render().reports).toEqual([]);
});

it('native canonical reel hashtags link to the same existing route, including attached Hindi marks', () => {
  const { links, spans } = render(viewer, ['cycling', 'नमस्ते', '2026', 'bad tag', 'Cycling']);
  expect(links).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ href: '/tags/cycling', children: ['#', 'cycling'] }),
      expect.objectContaining({
        href: `/tags/${encodeURIComponent('नमस्ते')}`,
        children: ['#', 'नमस्ते'],
      }),
      expect.objectContaining({ href: `/p/${post}` }),
    ]),
  );
  expect(
    links.filter(
      (entry) =>
        typeof (entry as { href?: unknown }).href === 'string' &&
        (entry as { href: string }).href.startsWith('/tags/'),
    ),
  ).toHaveLength(2);
  for (const tag of ['2026', 'bad tag', 'Cycling'])
    expect(spans).toContainEqual(expect.objectContaining({ children: ['#', tag] }));
});

it('reuses the existing bookmark control on the authorized companion post with the exact viewer projection', () => {
  for (const [owner, initialSaved] of [
    [viewer, false],
    [viewer, true],
    [author, true],
  ] as const) {
    expect(render(owner, [], initialSaved).saves).toEqual([
      {
        props: { postId: post, viewerId: owner, initialSaved },
        key: `${owner}:${post}`,
      },
    ]);
  }
  expect(render(undefined, [], true).saves).toEqual([]);
});

it('binds the Reel reaction to the exact native companion and current viewer', () => {
  expect(render(viewer).reactions).toEqual([
    {
      key: viewer + ':' + post,
      props: { postId: post, viewerId: viewer, count: 0, own: undefined },
    },
  ]);
  expect(render().reactions).toEqual([
    { key: ':' + post, props: { postId: post, viewerId: undefined, count: 0, own: undefined } },
  ]);
});
