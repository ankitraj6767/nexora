import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { tagPath } from '@/lib/hashtags';
import { searchPath } from '@/lib/search-origin';
import type { Suggestion } from '../../_ui/suggest-actions';

const owner = '0191bedb-95c0-7000-8000-000000000001';
const other = '0191bedb-95c0-7000-8000-000000000002';
const item: Suggestion = {
  kind: 'user',
  id: other,
  handle: 'fixture.user',
  name: 'Fixture user',
  verified: false,
};
type Reply = Awaited<ReturnType<typeof import('./search-suggest-actions').suggestSearchBox>>;
const ready = (query: string, actor = owner): Reply => ({
  kind: 'ready',
  owner: actor,
  query,
  suggestions: [item],
  partial: false,
});
const output = ts.transpileModule(
  readFileSync(new URL('./SearchBox.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Props = {
  children?: ReactNode;
  role?: string;
  disabled?: boolean;
  value?: string;
  href?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onFocus?: () => void;
  onChoose?: (value: Suggestion) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  suggestions?: Suggestion[];
};
const List = () => null;
function find(
  element: ReactNode,
  test: (element: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (!isValidElement<Props>(element)) return undefined;
  if (test(element)) return element;
  const children: ReactNode[] = Array.isArray(element.props.children)
    ? (element.props.children as ReactNode[])
    : [element.props.children];
  for (const child of children) {
    const found = find(child, test);
    if (found) return found;
  }
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  vi.useFakeTimers();
  let viewer = owner,
    cursor = 0;
  const slots: unknown[] = [];
  type Effect = { deps: unknown[]; cleanup?: () => void };
  const pending: (() => void)[] = [];
  const push = vi.fn();
  const action = vi.fn<(query: string, actor: string) => Promise<Reply>>();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (prior: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useId() {
        cursor++;
        return 'synthetic-list';
      },
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = cursor++;
        const old = slots[i] as Effect | undefined;
        if (
          deps.length === old?.deps.length &&
          deps.every((value, j) => Object.is(value, old.deps[j]))
        )
          return;
        pending.push(() => {
          old?.cleanup?.();
          const cleanup = run();
          slots[i] = {
            deps,
            cleanup: typeof cleanup === 'function' ? cleanup : undefined,
          } satisfies Effect;
        });
      },
    },
    'next/navigation': { useRouter: () => ({ push }) },
    '@nexora/design-tokens': { brand: { name: 'Synthetic' } },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/lib/hashtags': { tagPath },
    '@/lib/search-origin': { searchPath },
    '@/app/_post/reactions': { useReactionViewer: () => viewer },
    './search-suggest-actions': { suggestSearchBox: action },
    '../../_ui/SuggestionList': { SuggestionList: List, optionId: () => 'synthetic-option' },
  };
  const target = {} as typeof import('./SearchBox');
  (
    compileFunction(output, ['exports', 'require']) as (
      out: typeof target,
      req: (name: string) => unknown,
    ) => void
  )(target, (name) => {
    if (!(name in deps)) throw Error('Unexpected search box fixture dependency');
    return deps[name];
  });
  function render() {
    cursor = 0;
    const tree = target.SearchBox({ initialQuery: '', tab: 'people', origin: 'onboarding-people' });
    pending.splice(0).forEach((run) => run());
    return tree;
  }
  function input() {
    const element = find(render(), (e) => e.props.role === 'combobox');
    if (!element) throw Error('Missing synthetic combobox');
    return element.props;
  }
  return {
    action,
    push,
    input,
    render,
    list: () => find(render(), (e) => e.type === List)?.props,
    viewer: (id: string) => {
      viewer = id;
    },
    type: (value: string) => {
      const control = input();
      control.onFocus?.();
      control.onChange?.({ target: { value } });
      render();
    },
  };
}
afterEach(() => vi.useRealTimers());
it('hydrates before accepting input, discards old query receipt and synchronously retires old selection on typing', async () => {
  const f = fixture();
  expect(f.input().disabled).toBe(true);
  expect(f.input().disabled).toBe(false);
  const old = deferred<Reply>();
  f.action.mockReturnValueOnce(old.promise).mockResolvedValueOnce(ready('@latest'));
  f.type('@former');
  await vi.advanceTimersByTimeAsync(200);
  f.type('@latest');
  await vi.advanceTimersByTimeAsync(200);
  old.resolve(ready('@former'));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.action.mock.calls).toEqual([
    ['@former', owner],
    ['@latest', owner],
  ]);
  const list = f.list();
  expect(list?.suggestions).toEqual([item]);
  f.input().onChange?.({ target: { value: '@next' } });
  list?.onChoose?.(item);
  expect(f.push).not.toHaveBeenCalled();
  f.render();
  expect(f.list()).toBeUndefined();
});
it('retired owner or server scope change cannot show or choose even a later successful response', async () => {
  const f = fixture();
  f.render();
  const result = deferred<Reply>();
  f.action.mockReturnValueOnce(result.promise);
  f.type('@fixture');
  await vi.advanceTimersByTimeAsync(200);
  f.viewer(other);
  expect(f.input().disabled).toBe(true);
  expect(f.input().value).toBe('');
  result.resolve(ready('@fixture'));
  await vi.advanceTimersByTimeAsync(0);
  f.viewer(owner);
  expect(f.input().disabled).toBe(true);
  expect(f.list()).toBeUndefined();
  expect(f.push).not.toHaveBeenCalled();
  expect(find(f.render(), (e) => e.props.role === 'alert')).toBeDefined();

  const g = fixture();
  g.render();
  g.action.mockResolvedValueOnce({ kind: 'scope-changed' });
  g.type('@fixture');
  await vi.advanceTimersByTimeAsync(200);
  expect(g.input().disabled).toBe(true);
  expect(g.input().value).toBe('');
});
it('mismatched receipt is not selectable; exact current receipt opens only its own result', async () => {
  const f = fixture();
  f.render();
  f.action.mockResolvedValueOnce(ready('@wrong')).mockResolvedValueOnce(ready('@right'));
  f.type('@mismatch');
  await vi.advanceTimersByTimeAsync(200);
  expect(f.list()).toBeUndefined();
  f.type('@right');
  await vi.advanceTimersByTimeAsync(200);
  const list = f.list();
  expect(list?.suggestions).toEqual([item]);
  list?.onChoose?.(item);
  expect(f.push).toHaveBeenCalledExactlyOnceWith('/u/fixture.user');
});
