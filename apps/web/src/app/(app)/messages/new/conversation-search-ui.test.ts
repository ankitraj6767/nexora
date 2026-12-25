import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { searchMessagePeople } from './people-search-actions';

type Outcome = Awaited<ReturnType<typeof searchMessagePeople>>;
type Props = {
  children?: ReactNode;
  candidates?: { userId: string; handle: string; verified: boolean }[];
  viewerId?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
const viewer = '0191bedb-95c0-7000-8000-000000000004';
const first = { userId: 'first', handle: 'first', verified: false };
const second = { userId: 'second', handle: 'second', verified: false };
const result = (candidates: (typeof first)[]): Outcome => ({
  ok: true,
  candidates,
  partial: false,
});
const output = ts.transpileModule(
  readFileSync(new URL('./ConversationSearch.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function mount() {
  let cursor = 0;
  const state: unknown[] = [];
  const search = vi.fn<(viewerId: string, query: string) => Promise<Outcome>>();
  const pushState = vi.fn();
  const exports = {} as typeof import('./ConversationSearch');
  function NewConversationFixture() {
    return null;
  }
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [
          state[i],
          (next: unknown) => {
            state[i] = next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
      },
      useCallback: (callback: unknown) => callback,
      useEffect: vi.fn(),
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    './NewConversation': { NewConversation: NewConversationFixture },
    './people-search-actions': { searchMessagePeople: search },
  };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    target: typeof exports,
    require: (id: string) => unknown,
    window: {
      location: { pathname: string; search: string };
      history: { pushState: typeof pushState };
    },
  ) => void;
  load(
    exports,
    (id) => {
      if (!(id in deps)) throw new Error('Unexpected dependency ' + id);
      return deps[id];
    },
    { location: { pathname: '/messages/new', search: '?q=first' }, history: { pushState } },
  );
  function render() {
    cursor = 0;
    const tree = nodes(
      exports.ConversationSearch({
        viewerId: viewer,
        initialQuery: 'first',
        initialOutcome: result([first]),
      }),
    );
    return {
      child: tree.find((n) => n.type === NewConversationFixture),
      input: tree.find((n) => n.type === 'input')?.props,
      form: tree.find((n) => n.type === 'form')?.props,
      hasText: (label: string) => tree.some((n) => n.props.children === label),
    };
  }
  function submit(query: string) {
    render().input!.onChange!({ target: { value: query } });
    render().form!.onSubmit!({ preventDefault: vi.fn() });
  }
  return { render, submit, search, pushState };
}
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}
it('keeps one stable draft child while results clear, fail, or change', async () => {
  const f = mount();
  expect(f.render().child?.props.candidates).toEqual([first]);
  f.search.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
  f.submit('empty');
  const during = f.render().child;
  expect(during?.props.candidates).toEqual([]);
  await flush();
  expect(f.render().hasText('messages.peopleSearchFailed')).toBe(true);
  expect(f.render().child?.type).toBe(during?.type);
  expect(f.render().child?.key).toBe(during?.key);
  f.search.mockResolvedValueOnce(result([second]));
  f.submit('second');
  await flush();
  expect(f.render().child?.props.candidates).toEqual([second]);
  expect(f.render().child?.props.viewerId).toBe(viewer);
  expect(f.pushState).toHaveBeenLastCalledWith(null, '', '/messages/new?q=second');
});
it('ignores out-of-order old search results and preserves the latest URL', async () => {
  const f = mount();
  let resolveOld!: (result: Outcome) => void;
  f.search.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveOld = resolve;
    }),
  );
  f.search.mockResolvedValueOnce(result([second]));
  f.submit('old');
  f.submit('second');
  await flush();
  resolveOld(result([first]));
  await flush();
  expect(f.render().child?.props.candidates).toEqual([second]);
  expect(f.pushState).toHaveBeenCalledExactlyOnceWith(null, '', '/messages/new?q=second');
});
it('an account change unmounts the entire draft, including retained prior results', async () => {
  const f = mount();
  f.search.mockResolvedValueOnce({ ok: false, reason: 'changed' });
  f.submit('second');
  await flush();
  expect(f.render().child).toBeUndefined();
  expect(f.render().hasText('messages.searchAccountChanged')).toBe(true);
  expect(f.pushState).not.toHaveBeenCalled();
});
