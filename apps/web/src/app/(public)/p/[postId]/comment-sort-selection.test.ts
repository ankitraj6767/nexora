import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { commentThreadFingerprint } from './comment-thread-fingerprint';
import type { CommentView } from '@/lib/types';
import type { CommentSort } from './CommentThread';

const compiled = ts.transpileModule(
  readFileSync(new URL('./CommentThread.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'CommentThread.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const postId = '0191bedb-95c0-7000-8000-000000000001';
const first = { id: 'first', postId, replies: [] } as unknown as CommentView;
const second = { id: 'second', postId, replies: [] } as unknown as CommentView;
const initial = [first, second];
type Result =
  | { ok: true; sort: CommentSort; thread: CommentView[]; nextCursor?: string }
  | { ok: false; denied?: boolean };

function fixture() {
  const state: unknown[] = [];
  let cursor = 0;
  let priorDeps: unknown[] | undefined;
  let cleanup: (() => void) | undefined;
  let href = 'https://fixture.test/p/' + postId;
  const location = {
    get href() {
      return href;
    },
    get pathname() {
      return new URL(href).pathname;
    },
    replace: vi.fn(),
  };
  const history = {
    replaceState: vi.fn((_state: unknown, _title: string, where: string) => {
      href = new URL(where, href).href;
    }),
  };
  const pending: ((result: Result) => void)[] = [];
  const pendingGif: ((result: Result) => void)[] = [];
  const gifRead = vi.fn(() => new Promise<Result>((resolve) => pendingGif.push(resolve)));
  let currentViewer = '11111111-1111-4111-8111-111111111111';
  const read = vi.fn(() => new Promise<Result>((resolve) => pending.push(resolve)));
  const pin = vi.fn(() =>
    Promise.resolve({
      ok: true,
      thread: [
        { ...first, pinned: true },
        { ...second, pinned: false },
      ],
    }),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initialValue: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = initialValue;
        return [
          state[i],
          (value: unknown) => {
            state[i] =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(state[i])
                : value;
          },
        ];
      },
      useRef(initialValue: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initialValue };
        return state[i];
      },
      useEffect(effect: () => () => void, dependencies: unknown[]) {
        if (!priorDeps || dependencies.some((dep, index) => dep !== priorDeps?.[index])) {
          cleanup?.();
          priorDeps = dependencies;
          cleanup = effect();
        }
      },
    },
    'next/link': {},
    'next/navigation': {
      useRouter: () => ({ refresh: vi.fn() }),
      useSearchParams: () => new URL(href).searchParams,
    },
    '@/lib/format': {},
    '@/app/(app)/Avatar': {},
    '@/app/_analytics/AnalyticsProvider': {},
    '@/app/_post/reactions': { useReactionViewer: () => currentViewer },
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key }) },
    './comment-actions': { pinComment: pin },
    './comment-thread-fingerprint': { commentThreadFingerprint },
    './comment-sort-actions': { readSortedComments: read, readConfirmedGifThread: gifRead },
    '@/app/_post/Translatable': {},
    '@/app/(app)/ReportDialog': { ReportDialog: () => null },
    './useCommentSubmission': {},
    './useCommentRowOperation': {},
    './CommentEditControl': {},
    './CommentGif': { CommentGif: () => null, CommentGifAttachment: () => null },
    '@/lib/comment-receipt': {},
  };
  const exports = {} as typeof import('./CommentThread');
  const load = compileFunction(compiled, ['exports', 'require', 'window']) as (
    exports: typeof import('./CommentThread'),
    require: (name: string) => unknown,
    window: { location: typeof location; history: typeof history },
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw new Error('Unexpected dependency ' + name);
      return deps[name];
    },
    { location, history },
  );
  function render(
    comments = initial,
    id = postId,
    serverSort: CommentSort = 'OLDEST',
    canPin = false,
    nextCursor?: string,
  ) {
    cursor = 0;
    const tree = exports.CommentThread({
      postId: id,
      viewerId: '11111111-1111-4111-8111-111111111111',
      comments,
      nextCursor,
      sort: serverSort,
      canPin,
      canComment: true,
      sorts: ['OLDEST', 'NEWEST', 'MOST_LIKED', 'RELEVANT'],
    });
    const nodes: ReactElement<Record<string, unknown>>[] = [];
    function visit(node: unknown) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object' || !('props' in node)) return;
      const element = node as ReactElement<Record<string, unknown>>;
      nodes.push(element);
      visit(element.props.children);
    }
    visit(tree);
    const links = nodes.filter((n) => n.type === 'a');
    return {
      click: (label: string) => {
        const link = links.find((n) => n.props.children === label);
        (link?.props.onClick as (event: unknown) => void)({
          button: 0,
          preventDefault: () => undefined,
        });
      },
      selected: links.find((n) => n.props['aria-current'] === 'true')?.props.children,
      confirmedGif: (comment: CommentView) => {
        const composer = nodes.find(
          (n) => typeof n.type === 'function' && n.type.name === 'CommentComposer',
        );
        return (composer?.props.onConfirmedGif as (comment: CommentView) => Promise<void>)(comment);
      },
      gifNotice: nodes.find((n) => n.props.role === 'status')?.props,
      emptyNotice: nodes.some(
        (n) => Array.isArray(n.props.children) && n.props.children.includes('comments.empty'),
      ),

      loadMore: () => {
        const button = nodes.find(
          (n) => n.type === 'button' && n.props.children === 'graphList.loadMore',
        );
        (button?.props.onClick as (() => void) | undefined)?.();
      },
      review: links.some((n) => n.props.children === 'comments.reviewThread'),
      hasMore: nodes.some((n) => n.type === 'button' && n.props.children === 'graphList.loadMore'),
      recover: nodes
        .filter((n) => typeof n.type === 'function' && n.type.name === 'CommentItem')
        .at(-1)?.props.onRecoverDraft as
        | ((draft: { text: string; attachment?: boolean }) => void)
        | undefined,
      recovered: nodes.find((n) => n.props['aria-label'] === 'comments.recoveredDraft')?.props,
      origins: nodes
        .filter((n) => typeof n.type === 'function' && n.type.name === 'CommentItem')
        .map((n) => n.props.originCursor),
      pin: async () => {
        const item = nodes.find(
          (n) => typeof n.type === 'function' && n.type.name === 'CommentItem',
        );
        await (item?.props.onPin as (id: string, pinned: boolean) => Promise<unknown>)(
          'first',
          true,
        );
      },
      pinned: nodes
        .filter((n) => typeof n.type === 'function' && n.type.name === 'CommentItem')
        .map((n) => (n.props.comment as CommentView).pinned),
      ids: nodes
        .filter((n) => typeof n.type === 'function' && n.type.name === 'CommentItem')
        .map((n) => (n.props.comment as CommentView).id),
      error: nodes.some((n) => n.props.role === 'alert'),
    };
  }
  return {
    render,
    read,
    pin,
    gifRead,
    viewer: (id: string) => {
      currentViewer = id;
    },
    resolveGif: async (index: number, result: Result) => {
      pendingGif[index]?.(result);
      await Promise.resolve();
    },
    history,
    location,
    resolve: async (index: number, result: Result) => {
      pending[index]?.(result);
      await Promise.resolve();
    },
  };
}

it('only the latest accepted read changes order and the canonical URL, never a stale rapid-sort response', async () => {
  const f = fixture();
  f.render().click('comments.sortNewest');
  f.render().click('comments.sortMostLiked');
  expect(f.history.replaceState).not.toHaveBeenCalled();
  await f.resolve(0, { ok: true, sort: 'NEWEST', thread: [second, first] });
  expect(f.render().selected).toBe('comments.sortOldest');
  expect(f.history.replaceState).not.toHaveBeenCalled();
  await f.resolve(1, { ok: true, sort: 'MOST_LIKED', thread: [second, first] });
  expect(f.render().selected).toBe('comments.sortMostLiked');
  expect(f.render().ids).toEqual(['second', 'first']);
  expect(f.history.replaceState).toHaveBeenCalledExactlyOnceWith(
    null,
    '',
    `/p/${postId}?sort=MOST_LIKED`,
  );
});

it('leaves rows and URL unchanged on a transient refusal and ignores results from an old post scope', async () => {
  const f = fixture();
  f.render().click('comments.sortNewest');
  await f.resolve(0, { ok: false });
  expect(f.render().selected).toBe('comments.sortOldest');
  expect(f.render().ids).toEqual(['first', 'second']);
  expect(f.render().error).toBe(true);
  expect(f.history.replaceState).not.toHaveBeenCalled();
  f.render().click('comments.sortNewest');
  f.render([], 'another-post');
  await f.resolve(1, { ok: true, sort: 'NEWEST', thread: [second, first] });
  expect(f.history.replaceState).not.toHaveBeenCalled();
});

it('retains the genuine confirmed pin projection across an equivalent new RSC comments array, but retires it on changed viewer data', async () => {
  const f = fixture();
  f.render().click('comments.sortNewest');
  await f.resolve(0, { ok: true, sort: 'NEWEST', thread: [second, first] });
  expect(f.render().ids).toEqual(['second', 'first']);
  await f.render().pin();
  expect(f.pin).toHaveBeenCalledExactlyOnceWith(
    postId,
    'first',
    true,
    'NEWEST',
    50,
    '11111111-1111-4111-8111-111111111111',
  );
  expect(f.render().ids).toEqual(['first', 'second']);
  expect(f.render().pinned).toEqual([true, false]);
  const equivalent = initial.map((row) => ({ ...row, replies: [...(row.replies ?? [])] }));
  expect(f.render(equivalent).ids).toEqual(['first', 'second']);
  expect(f.render(equivalent).pinned).toEqual([true, false]);
  const changed = [
    { ...second, body: 'Viewer changed' },
    { ...first, body: null, collapsed: true },
  ];
  expect(f.render(changed).ids).toEqual(['second', 'first']);
  expect(f.render(changed).pinned).not.toContain(true);
});

it('keeps a confirmed pin when a delayed NEWEST render contains exactly the pre-pin active rows; retires on acknowledgment', async () => {
  const f = fixture();
  f.render().click('comments.sortNewest');
  await f.resolve(0, { ok: true, sort: 'NEWEST', thread: [second, first] });
  expect(f.render().ids).toEqual(['second', 'first']);
  await f.render().pin();
  const oldNewest = [second, first].map((row) => ({ ...row, replies: [...(row.replies ?? [])] }));
  expect(f.render(oldNewest, postId, 'NEWEST').ids).toEqual(['first', 'second']);
  expect(f.render(oldNewest, postId, 'NEWEST').pinned).toEqual([true, false]);
  const acknowledged = [
    { ...first, pinned: true },
    { ...second, pinned: false },
  ];
  expect(f.render(acknowledged, postId, 'NEWEST').pinned).toEqual([true, false]);
  // The fresh server acknowledgment retires the local receipt. A later legitimate unpin
  // is no longer confused with the earlier stale handoff.
  expect(f.render(oldNewest, postId, 'NEWEST').ids).toEqual(['second', 'first']);
  expect(f.render(oldNewest, postId, 'NEWEST').pinned).not.toContain(true);
});

it('accepts the pin receipt when the equivalent sorted server handoff arrives during the write', async () => {
  const f = fixture();
  f.render().click('comments.sortNewest');
  await f.resolve(0, { ok: true, sort: 'NEWEST', thread: [second, first] });
  let resolve!: (result: { ok: boolean; thread: CommentView[] }) => void;
  f.pin.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const pin = f.render().pin();
  expect(f.render([second, first], postId, 'NEWEST').ids).toEqual(['second', 'first']);
  resolve({
    ok: true,
    thread: [
      { ...first, pinned: true },
      { ...second, pinned: false },
    ],
  });
  await pin;
  expect(f.render([second, first], postId, 'NEWEST').ids).toEqual(['first', 'second']);
  expect(f.render([second, first], postId, 'NEWEST').pinned).toEqual([true, false]);
});

it('a changed permission or collapsed viewer-filtered row permanently supersedes a local pin receipt', async () => {
  const f = fixture();
  f.render(initial, postId, 'OLDEST', true).click('comments.sortNewest');
  await f.resolve(0, { ok: true, sort: 'NEWEST', thread: [second, first] });
  await f.render(initial, postId, 'OLDEST', true).pin();
  const stale = [second, first];
  expect(f.render(stale, postId, 'NEWEST', true).pinned).toEqual([true, false]);
  expect(f.render(stale, postId, 'NEWEST', false).pinned).not.toContain(true);
  expect(f.render(stale, postId, 'NEWEST', true).pinned).not.toContain(true);
});

const confirmedGifRow = {
  id: '33333333-3333-4333-8333-333333333333',
  postId,
  authorId: '11111111-1111-4111-8111-111111111111',
  body: '',
  gif: { id: '44444444-4444-4444-8444-444444444444' },
  replies: [],
} as unknown as CommentView;

it('exact confirmed GIF callback reads current native thread, does not invent a local row before native receipt, then bridges stale RSC', async () => {
  const f = fixture();
  const operation = f.render([]).confirmedGif(confirmedGifRow);
  expect(f.gifRead).toHaveBeenCalledExactlyOnceWith(
    {
      postId,
      viewerId: '11111111-1111-4111-8111-111111111111',
      commentId: confirmedGifRow.id,
      parentCommentId: undefined,
      body: '',
      gifMediaId: confirmedGifRow.gif?.id,
    },
    'OLDEST',
    50,
  );
  expect(f.render([]).ids).toEqual([]);
  expect(f.render([]).gifNotice).toBeDefined();
  expect(f.render([]).emptyNotice).toBe(false);
  await f.resolveGif(0, { ok: true, sort: 'OLDEST', thread: [confirmedGifRow] });
  await operation;
  expect(f.render([]).ids).toEqual([confirmedGifRow.id]);
  expect(f.render([]).gifNotice).toBeUndefined();
  const actual = [confirmedGifRow];
  expect(f.render(actual).ids).toEqual([confirmedGifRow.id]);
  expect(f.render([]).ids).toEqual([]); // later genuine changed current projection retires helper
});
it('missing current native row remains confirmed review, no optimistic row and no replay', async () => {
  const f = fixture();
  const operation = f.render([]).confirmedGif(confirmedGifRow);
  await f.resolveGif(0, { ok: false });
  await operation;
  expect(f.render([]).ids).toEqual([]);
  expect(f.render([]).gifNotice).toBeDefined();
  expect(f.render([]).emptyNotice).toBe(false);
  expect(f.gifRead).toHaveBeenCalledTimes(1);
});
it('old owner and late native read cannot disclose GIF after scope retirement, even if actor changes back', async () => {
  const f = fixture();
  const operation = f.render([]).confirmedGif(confirmedGifRow);
  f.viewer('66666666-6666-4666-8666-666666666666');
  expect(f.render([]).gifNotice).toBeUndefined();
  await f.resolveGif(0, { ok: true, sort: 'OLDEST', thread: [confirmedGifRow] });
  await operation;
  expect(f.render([]).ids).toEqual([]);
  f.viewer('11111111-1111-4111-8111-111111111111');
  expect(f.render([]).ids).toEqual([]);
  expect(f.render([]).gifNotice).toBeUndefined();
});

it('appends current native root windows, retains empty continuation, retries transient without retiring known rows', async () => {
  const f = fixture(),
    third = { ...first, id: 'third' };
  const render = () => f.render(initial, postId, 'OLDEST', false, 'opaque_first');
  render().loadMore();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(postId, 'OLDEST', 50, 'opaque_first');
  await f.resolve(0, { ok: true, sort: 'OLDEST', thread: [], nextCursor: 'opaque_second' });
  expect(render().ids).toEqual(['first', 'second']);
  expect(render().hasMore).toBe(true);
  render().loadMore();
  await f.resolve(1, { ok: false });
  expect(render().error).toBe(true);
  expect(render().hasMore).toBe(true);
  render().loadMore();
  await f.resolve(2, { ok: true, sort: 'OLDEST', thread: [third] });
  expect(render().ids).toEqual(['first', 'second', 'third']);
  expect(render().origins).toEqual([undefined, undefined, 'opaque_second']);
  expect(render().hasMore).toBe(false);
});
it('refuses repeated/duplicate continuation and preserves original rows', async () => {
  const f = fixture();
  const render = () => f.render(initial, postId, 'OLDEST', false, 'opaque_first');
  render().loadMore();
  await f.resolve(0, { ok: true, sort: 'OLDEST', thread: [first], nextCursor: 'opaque_next' });
  expect(render().ids).toEqual(['first', 'second']);
  expect(render().hasMore).toBe(true);
  expect(render().error).toBe(true);
});

it('retains a retired later-row local draft only in the originating current owner and post', async () => {
  const f = fixture();
  f.render(initial, postId, 'OLDEST', false, 'cursor_one').loadMore();
  await f.resolve(0, { ok: true, sort: 'OLDEST', thread: [{ ...first, id: 'third' }] });
  const later = f.render(initial, postId, 'OLDEST', false, 'cursor_one');
  expect(later.origins.at(-1)).toBe('cursor_one');
  expect(later.recover).toBeTypeOf('function');
  const staleRecovery = later.recover!;
  expect(f.render(initial, postId, 'OLDEST', false, 'cursor_replaced').origins).toEqual([
    undefined,
    undefined,
  ]);
  staleRecovery({ text: 'owned draft', attachment: true });
  expect(
    JSON.stringify(f.render(initial, postId, 'OLDEST', false, 'cursor_replaced').recovered),
  ).toContain('owned draft');
  f.viewer('different-owner');
  expect(f.render(initial, postId, 'OLDEST', false, 'cursor_replaced').recovered).toBeUndefined();
  staleRecovery({ text: 'must not surface' });
  f.viewer('11111111-1111-4111-8111-111111111111');
  expect(f.render(initial, postId, 'OLDEST', false, 'cursor_replaced').recovered).toBeUndefined();
});

it('retires a local native snapshot continuation and recovers a typed later draft when only incoming cursor changes', async () => {
  const f = fixture();
  f.render(initial, postId, 'OLDEST', false, 'cursor_initial').click('comments.sortNewest');
  await f.resolve(0, {
    ok: true,
    sort: 'NEWEST',
    thread: [second, first],
    nextCursor: 'cursor_local',
  });
  f.render(initial, postId, 'OLDEST', false, 'cursor_initial').loadMore();
  await f.resolve(1, { ok: true, sort: 'NEWEST', thread: [{ ...first, id: 'later' }] });
  const later = f.render(initial, postId, 'OLDEST', false, 'cursor_initial');
  expect(later.ids).toEqual(['second', 'first', 'later']);
  const retire = later.recover!;
  const changed = f.render(initial, postId, 'OLDEST', false, 'cursor_replaced');
  expect(changed.ids).toEqual(['second', 'first']);
  expect(changed.hasMore).toBe(false);
  expect(changed.review).toBe(true);
  retire({ text: 'kept reply' });
  expect(
    JSON.stringify(f.render(initial, postId, 'OLDEST', false, 'cursor_replaced').recovered),
  ).toContain('kept reply');
  const old = f.render(initial, postId, 'OLDEST', false, 'cursor_initial');
  expect(old.ids).toEqual(['second', 'first']);
  expect(old.hasMore).toBe(false);
  expect(old.review).toBe(true);
});
