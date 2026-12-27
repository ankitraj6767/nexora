import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { appendStoryViewers } from '@/lib/story-viewers-receipt';
import type { StoryViewersReceipt } from './story-viewers-read';
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333';
const createdAt = '2026-12-27T00:00:00Z';
const row = {
  userId: other,
  handle: 'fixture.viewer',
  displayName: 'Visible fixture watcher',
  viewedAt: '2026-12-27T01:00:00Z',
  completed: true,
};
const ready = (items: (typeof row)[], nextCursor: string | null): StoryViewersReceipt => ({
  kind: 'ready',
  owner,
  storyId: id,
  createdAt,
  value: { items, nextCursor },
});
const source = ts.transpileModule(
  readFileSync(new URL('./StoryViewersDialog.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Props = { children?: ReactNode; onClick?: () => void; disabled?: boolean };
function find(
  element: ReactNode,
  predicate: (e: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (!isValidElement<Props>(element)) return;
  if (predicate(element)) return element;
  for (const child of Array.isArray(element.props.children)
    ? (element.props.children as ReactNode[])
    : [element.props.children]) {
    const result = find(child, predicate);
    if (result) return result;
  }
}
function fixture() {
  let viewer = owner,
    hook = 0;
  const slots: unknown[] = [],
    effects: (() => void)[] = [];
  type Effect = { deps: unknown[]; cleanup?: () => void };
  const read = vi.fn<typeof import('./story-viewers-read').readOwnStoryViewers>();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useRef(initial: unknown) {
        const i = hook++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useState(initial: unknown) {
        const i = hook++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] = next;
          },
        ];
      },
      useCallback(callback: unknown, dependencies: unknown[]) {
        const i = hook++;
        const prior = slots[i] as { dependencies: unknown[]; callback: unknown } | undefined;
        if (prior && dependencies.every((v, j) => Object.is(v, prior.dependencies[j])))
          return prior.callback;
        slots[i] = { dependencies, callback };
        return callback;
      },
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = hook++;
        const previous = slots[i] as Effect | undefined;
        if (previous && deps.every((v, j) => Object.is(v, previous.deps[j]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          const cleanup = run();
          slots[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
        });
      },
    },
    'next/link': {
      default: ({ children, href }: { children: ReactNode; href: string }) =>
        jsx('a', { href, children }),
    },
    '@/app/_post/reactions': { useReactionViewer: () => viewer },
    '@/lib/story-viewers-receipt': { appendStoryViewers },
    './story-viewers-read': { readOwnStoryViewers: read },
    '@/lib/format': { relativeTime: () => 'Synthetic time' },
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key, formatLocale: 'en-IN' }) },
    '../../../_ui/Dialog': { Dialog: () => null },
    '../../Avatar': { Avatar: () => null },
  };
  const mod = {} as typeof import('./StoryViewersDialog');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof mod,
      req: (name: string) => unknown,
    ) => void
  )(mod, (name) => {
    if (!(name in deps)) throw Error('Unexpected synthetic viewers dependency: ' + name);
    return deps[name];
  });
  const dialog = mod.StoryViewersDialog({
    owner,
    storyId: id,
    createdAt,
    open: true,
    onClose: () => {},
  });
  if (!isValidElement<Props>(dialog) || !isValidElement(dialog.props.children))
    throw Error('Missing selected current viewer list');
  const selected = dialog.props.children as ReactElement<{
    owner: string;
    storyId: string;
    createdAt: string;
  }>;
  const List = selected.type as (props: typeof selected.props) => ReactNode;
  function render() {
    hook = 0;
    const tree = List(selected.props);
    effects.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    read,
    render,
    html: () => renderToStaticMarkup(render()),
    button: (label: string) =>
      find(render(), (e) => e.type === 'button' && e.props.children === label)?.props,
    viewer: (next: string) => {
      viewer = next;
    },
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
it('current owner reads only selected frame and opaque page; duplicate/cyclic reply clears old rows and review retries fresh first page', async () => {
  const f = fixture();
  f.read
    .mockResolvedValueOnce(ready([row], 'cursor_two'))
    .mockResolvedValueOnce(ready([], 'cursor_three'))
    .mockResolvedValueOnce(ready([], 'cursor_two'))
    .mockResolvedValueOnce(ready([], null));
  void f.render();
  await settle();
  expect(f.html()).toContain(row.displayName);
  expect(f.html()).toContain('/u/' + row.handle);
  expect(f.read).toHaveBeenCalledExactlyOnceWith(owner, id, createdAt, undefined);
  const more = f.button('stories.loadMore');
  more?.onClick?.();
  more?.onClick?.();
  await settle();
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.read).toHaveBeenLastCalledWith(owner, id, createdAt, 'cursor_two');
  expect(f.html()).toContain(row.displayName);
  f.button('stories.loadMore')?.onClick?.();
  await settle();
  expect(f.html()).toContain('stories.viewersError');
  expect(f.html()).not.toContain(row.displayName);
  f.button('common.retry')?.onClick?.();
  await settle();
  expect(f.read).toHaveBeenLastCalledWith(owner, id, createdAt, undefined);
  expect(f.html()).toContain('stories.viewersEmpty');
});
it('old current owner retires known private rows and ignores late continuation, never resumes on prior account', async () => {
  const f = fixture();
  let resolve: (value: StoryViewersReceipt) => void = () => {};
  f.read.mockResolvedValueOnce(ready([row], 'cursor_two')).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  void f.render();
  await settle();
  const more = f.button('stories.loadMore');
  more?.onClick?.();
  f.viewer(other);
  expect(f.html()).toContain('stories.storyScopeChanged');
  expect(f.html()).not.toContain(row.displayName);
  resolve(ready([row], null));
  await settle();
  f.viewer(owner);
  expect(f.html()).toContain('stories.storyScopeChanged');
  more?.onClick?.();
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.html()).not.toContain(row.displayName);
});
it('wrong actor never triggers even first private read; empty continuation not empty end', async () => {
  const wrong = fixture();
  wrong.viewer(other);
  expect(wrong.html()).toContain('stories.storyScopeChanged');
  expect(wrong.read).not.toHaveBeenCalled();
  const current = fixture();
  current.read.mockResolvedValueOnce(ready([], 'more'));
  void current.render();
  await settle();
  expect(current.html()).not.toContain('stories.viewersEmpty');
  expect(current.button('stories.loadMore')).toBeDefined();
});
