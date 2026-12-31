import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Panel = typeof import('./ReactionsDialog').ReactionsDialog;
type Read = typeof import('./post-actions').reactionActors;
type Effect = () => void | (() => void);
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  role?: string;
  href?: string;
  open?: boolean;
};
const postId = '11111111-1111-4111-8111-111111111111';
const cursor = 'opaque.signed-cursor';
const first = { userId: 'fixture-1', handle: 'first', name: 'First fixture' };
const second = { userId: 'fixture-2', handle: 'second', name: 'Second fixture' };
const firstPage = {
  ok: true,
  people: [first],
  hidden: 0,
  nextCursor: cursor,
  breakdown: { LIKE: 2 },
};
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
const t = (key: string) => key;
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./ReactionsDialog.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { ReactionsDialog: Panel },
  dependency: (scope: string) => unknown,
) => void;

function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
function text(node: ReactNode): string {
  if (typeof node === 'string') return node;
  return isValidElement<Props>(node)
    ? Children.toArray(node.props.children).map(text).join('')
    : '';
}
function setup(read = vi.fn<Read>(), target = postId) {
  const states: unknown[] = [];
  const source = {} as { ReactionsDialog: Panel };
  let index = 0;
  let effect: Effect | undefined;
  let cleanup: (() => void) | void;
  let retired = false;
  const dialog = () => null;
  const link = () => null;
  const deps: Record<string, unknown> = {
    react: {
      useState: (value: unknown) => {
        const i = index++;
        if (!(i in states)) states[i] = value;
        return [
          states[i],
          (change: unknown) => {
            if (retired) return;
            states[i] =
              typeof change === 'function'
                ? (change as (previous: unknown) => unknown)(states[i])
                : change;
          },
        ];
      },
      useRef: (value: unknown) => ({ current: value }),
      useEffect: (next: Effect) => {
        effect = next;
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: link },
    '@/i18n/client': { useT: () => t },
    '../_ui/Dialog': { Dialog: dialog },
    '../(app)/Avatar': { Avatar: () => null },
    './post-actions': { reactionActors: read },
    './reactions': {
      useReactionTypes: () => ['LIKE'],
      reactionGlyph: t,
      reactionLabel: (_t: unknown, key: string) => key,
    },
  };
  load(source, (scope) => {
    if (!(scope in deps))
      throw new Error(`Unexpected synthetic reaction dialog dependency ${scope}`);
    return deps[scope];
  });
  return {
    read,
    render(open = true) {
      index = 0;
      const tree = nodes(
        source.ReactionsDialog({ postId: target, open, onClose: () => undefined }),
      );
      return {
        open: tree.find((node) => node.type === dialog)?.props.open,
        more: tree.find(
          (node) =>
            node.type === 'button' &&
            ['post.reactionsLoadMore', 'common.loading'].includes(text(node)),
        ),
        people: tree.filter((node) => node.type === link).map((node) => node.props.href),
        alerts: tree.filter((node) => node.props.role === 'alert').map(text),
      };
    },
    commit() {
      cleanup?.();
      cleanup = effect?.();
    },
    unmount() {
      cleanup?.();
      retired = true;
    },
  };
}

it.each([false, true])(
  'recovers a rejected continuation without rereading on close/reopen=%s',
  async (close) => {
    const f = setup();
    f.read.mockResolvedValueOnce(firstPage);
    f.render();
    f.commit();
    await settled();
    const initial = f.render();
    expect(initial.people).toEqual(['/u/first']);
    const rejection = Promise.reject(new Error('synthetic transport details'));
    // Own rejection handler ensures the fixture is stable independently of the dialog callback.
    void rejection.catch(() => undefined);
    f.read.mockReturnValueOnce(rejection);
    initial.more?.props.onClick?.();
    expect(f.render().more?.props.disabled).toBe(true);
    if (close) {
      expect(f.render(false).open).toBe(false);
      f.commit();
    }
    await settled();
    const failed = f.render();
    f.commit();
    expect(failed.open).toBe(true);
    expect(failed.people).toEqual(['/u/first']);
    expect(failed.alerts).toEqual(['post.reactionsLoadError']);
    expect(failed.more?.props.disabled).toBe(false);
    expect(f.read.mock.calls).toEqual([
      [postId, null],
      [postId, null, cursor],
    ]);
    f.read.mockResolvedValueOnce({ ok: true, people: [first, second], nextCursor: null });
    failed.more?.props.onClick?.();
    await settled();
    expect(f.render().people).toEqual(['/u/first', '/u/second']);
    expect(f.render().alerts).toEqual([]);
    expect(f.render().more).toBeUndefined();
    expect(f.read.mock.calls).toEqual([
      [postId, null],
      [postId, null, cursor],
      [postId, null, cursor],
    ]);
  },
);

it('retains localized structured failure behavior and never transfers retired dialog state to a new keyed target', async () => {
  const read = vi.fn<Read>();
  const old = setup(read);
  read.mockResolvedValueOnce(firstPage);
  old.render();
  old.commit();
  await settled();
  read.mockResolvedValueOnce({ ok: false, error: 'existing localized failure' });
  old.render().more?.props.onClick?.();
  await settled();
  expect(old.render().alerts).toEqual(['existing localized failure']);
  let reject!: (reason: Error) => void;
  read.mockReturnValueOnce(
    new Promise((_resolve, failure) => {
      reject = failure;
    }),
  );
  old.render().more?.props.onClick?.();
  old.unmount();
  const newTarget = '22222222-2222-4222-8222-222222222222';
  const current = setup(read, newTarget);
  read.mockResolvedValueOnce({ ok: true, people: [second], nextCursor: null });
  current.render();
  current.commit();
  await settled();
  reject(new Error('retired request'));
  await settled();
  expect(current.render().people).toEqual(['/u/second']);
  expect(current.render().alerts).toEqual([]);
  expect(current.render().more).toBeUndefined();
  expect(read.mock.calls).toEqual([
    [postId, null],
    [postId, null, cursor],
    [postId, null, cursor],
    [newTarget, null],
  ]);
});
