import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { OwnListCursor, OwnListKind, OwnListPage, OwnListRow } from './own-lists';

type Component = typeof import('./OwnListRows').OwnListRows;
type Result = { ok: true; page: OwnListPage } | { ok: false; error: string; code?: string };
type Undo = { ok: boolean; error?: string; code?: string };
const owner = { userId: 'owner', binding: 'binding' };
const when = '2026-06-01T00:00:00Z';
const one = row('first');
const two = row('confirmed');
const three = row('newer');
const cursor = (beforeId: string): OwnListCursor => ({ before: when, beforeId });

function row(id: string): OwnListRow {
  return {
    userId: id,
    since: when,
    scope: 'FEED',
    summary: { userId: id, handle: id, displayName: id, verified: false },
  };
}

const output = ts.transpileModule(
  readFileSync(new URL('./OwnListRows.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'OwnListRows.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
}

function mount(initialRows = [one], kind: OwnListKind = 'muted') {
  const slots: unknown[] = [];
  const effects = new Map<number, unknown[]>();
  const pendingEffects: (() => void)[] = [];
  const focused: string[] = [];
  let index = 0;
  let loading: Promise<void> | undefined;
  const read =
    vi.fn<(scope: typeof owner, kind: string, after: OwnListCursor) => Promise<Result>>();
  const undo = vi.fn<(scope: typeof owner, kind: string, id: string) => Promise<Undo>>();
  const nonMuteActions = vi.fn();
  class Row {
    constructor(private readonly id: string) {}
    focus() {
      focused.push(this.id);
    }
  }
  type Props = {
    children?: ReactNode;
    action?: ReactNode;
    unavailableAction?: ReactNode;
    summary?: OwnListRow['summary'];
    onClick?: () => void;
    'aria-label'?: string;
    ref?: { current: { children: { item: (position: number) => Row | null } } | null };
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [
      node,
      ...Children.toArray(node.props.children).flatMap(elements),
      ...Children.toArray(
        node.props.summary ? node.props.action : node.props.unavailableAction,
      ).flatMap(elements),
    ];
  }
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots))
          slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] =
              typeof value === 'function'
                ? (value as (before: unknown) => unknown)(slots[at])
                : value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect: (run: () => void, deps: unknown[]) => {
        const at = index++;
        const old = effects.get(at);
        if (old && deps.every((value, n) => Object.is(value, old[n]))) return;
        effects.set(at, deps);
        pendingEffects.push(run);
      },
      useTransition: () => [
        false,
        (run: () => Promise<void>) => {
          loading = run();
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/lib/format': { absoluteTime: () => when },
    '../PersonRow': {
      PersonRow: ({ summary, action, unavailableAction }: Props) =>
        jsx('div', { children: [summary?.displayName, summary ? action : unavailableAction] }),
    },
    './own-list-actions': { loadOwnListPage: read, removeOwnListAccount: undo },
    './security/step-up-actions': { verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }) },
  };
  const exports = {} as { OwnListRows: Component };
  const load = compileFunction(output, ['exports', 'require', 'HTMLElement']) as (
    exports: { OwnListRows: Component },
    find: (key: string) => unknown,
    row: typeof Row,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in dependencies)) throw Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
    Row,
  );

  function render() {
    index = 0;
    const tree = exports.OwnListRows({
      kind,
      owner,
      initialRows,
      initialNext: cursor(one.userId),
    });
    const nodes = elements(tree);
    const ids = nodes.flatMap((node) => node.props.summary?.userId ?? []);
    const ref = nodes.find((item) => item.type === 'ul')?.props.ref;
    if (ref) {
      ref.current = {
        children: { item: (position) => (ids[position] ? new Row(ids[position]) : null) },
      };
    }
    for (const run of pendingEffects.splice(0)) run();
    return { tree, nodes, ids };
  }

  function click(predicate: (props: Props) => boolean) {
    const button = render().nodes.find((node) => node.type === 'button' && predicate(node.props));
    if (!button?.props.onClick) throw Error('Expected fixture control');
    button.props.onClick();
  }

  return {
    read,
    undo,
    nonMuteActions,
    focused,
    current: () => render().ids,
    html: () => renderToStaticMarkup(render().tree),
    loadMore: () => click((props) => props.children === 'graphList.loadMore'),
    unmute: () => {
      click((props) => props['aria-label'] === 'settings.mutedPage.unmute: confirmed');
      click(
        (props) =>
          props['aria-label'] === undefined && props.children === 'settings.mutedPage.unmute',
      );
    },
    undoUnavailable: () => {
      const label = {
        muted: 'settings.mutedPage.unmute',
        restricted: 'settings.restrictedPage.unrestrict',
        closeFriends: 'settings.closeFriendsPage.remove',
      }[kind];
      click((props) => props['aria-label'] === `${label}: settings.ownLists.thisAccount`);
      click((props) => props['aria-label'] === undefined && props.children === label);
    },
    loaded: () => loading,
  };
}

async function existingSecondPage(test: ReturnType<typeof mount>) {
  test.read.mockResolvedValueOnce({ ok: true, page: { rows: [two], next: cursor(two.userId) } });
  test.loadMore();
  await test.loaded();
  expect(test.current()).toEqual([one.userId, two.userId]);
}

it('does not restore a confirmed removal from an earlier request snapshot and still focuses the appended row', async () => {
  const test = mount();
  await existingSecondPage(test);
  const waiting = deferred<Result>();
  test.read.mockReturnValueOnce(waiting.promise);
  test.loadMore();

  test.undo.mockResolvedValueOnce({ ok: true });
  test.unmute();
  await Promise.resolve();
  await Promise.resolve();
  expect(test.current()).toEqual([one.userId]);

  waiting.resolve({ ok: true, page: { rows: [two, three, three], next: null } });
  await test.loaded();
  expect(test.current()).toEqual([one.userId, three.userId]);
  expect(test.focused.at(-1)).toBe(three.userId);
  expect(test.undo).toHaveBeenCalledExactlyOnceWith(owner, 'muted', two.userId);
  expect(test.nonMuteActions).not.toHaveBeenCalled();
  expect(test.read.mock.calls).toEqual([
    [owner, 'muted', cursor(one.userId)],
    [owner, 'muted', cursor(two.userId)],
  ]);
});

it('does not announce or remove a pending/refused mutation even if the append finishes first', async () => {
  const test = mount();
  await existingSecondPage(test);
  const waiting = deferred<Result>();
  const refusal = deferred<Undo>();
  test.undo.mockReturnValueOnce(refusal.promise);
  test.unmute();
  expect(test.current()).toEqual([one.userId, two.userId]);
  expect(test.html()).not.toContain('settings.mutedPage.done');
  test.read.mockReturnValueOnce(waiting.promise);
  test.loadMore();

  waiting.resolve({ ok: true, page: { rows: [two, three], next: null } });
  await test.loaded();
  expect(test.current()).toEqual([one.userId, two.userId, three.userId]);
  expect(test.focused.at(-1)).toBe(three.userId);

  refusal.resolve({ ok: false, error: 'Fixture removal refused.' });
  await refusal.promise;
  expect(test.current()).toEqual([one.userId, two.userId, three.userId]);
  expect(test.html()).toContain('Fixture removal refused.');
});

it('does not change the current rows or focus when the read endpoint refuses', async () => {
  const test = mount();
  await existingSecondPage(test);
  test.read.mockResolvedValueOnce({ ok: false, error: 'Fixture read refused.' });
  test.loadMore();
  await test.loaded();
  expect(test.current()).toEqual([one.userId, two.userId]);
  expect(test.html()).toContain('Fixture read refused.');
  expect(test.html()).toContain('graphList.loadMore');
  expect(test.focused).toEqual([two.userId]);
  expect(test.undo).not.toHaveBeenCalled();
});

it.each(['muted', 'restricted', 'closeFriends'] as const)(
  'keeps the exact %s undo available when the owned row has no profile summary',
  async (kind) => {
    const withheld = { userId: 'withheld-relationship-fixture', since: when };
    const test = mount([withheld], kind);
    const handler = test.undo;
    handler.mockResolvedValueOnce({ ok: true });
    expect(test.html()).toContain('settings.ownLists.thisAccount');
    expect(test.html()).not.toContain(withheld.userId);
    test.undoUnavailable();
    await Promise.resolve();
    expect(handler).toHaveBeenCalledExactlyOnceWith(owner, kind, withheld.userId);
  },
);

it('retires a stale owner list rather than presenting an uncertain removal as success', async () => {
  const test = mount();
  await existingSecondPage(test);
  test.undo.mockResolvedValueOnce({ ok: false, code: 'OUTCOME_UNCONFIRMED' });
  test.unmute();
  await Promise.resolve();
  expect(test.html()).toContain('settings.ownLists.reviewList');
  expect(test.html()).not.toContain('settings.mutedPage.done');
});
