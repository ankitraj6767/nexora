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
  | { ok: true; sort: CommentSort; thread: CommentView[] }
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
            state[i] = value;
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
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key }) },
    './comment-actions': { pinComment: pin },
    './comment-thread-fingerprint': { commentThreadFingerprint },
    './comment-sort-actions': { readSortedComments: read },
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
  ) {
    cursor = 0;
    const tree = exports.CommentThread({
      postId: id,
      viewerId: '11111111-1111-4111-8111-111111111111',
      comments,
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
