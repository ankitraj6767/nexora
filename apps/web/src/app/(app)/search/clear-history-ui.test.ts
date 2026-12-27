import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ClearHistoryReceipt } from './search-actions';

const owner = '0191bedb-95c0-7000-8000-000000000001';
const other = '0191bedb-95c0-7000-8000-000000000002';
const privateText = 'Synthetic private query';
const reviewHref = '/search?from=onboarding-people';
const output = ts.transpileModule(
  readFileSync(new URL('./ClearHistory.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Control = ReactElement<{ children?: ReactNode; onClick?: () => void; disabled?: boolean }>;
function buttons(element: ReactNode): Control[] {
  if (!isValidElement<Control['props']>(element)) return [];
  if (element.type === 'button') return [element];
  const children = Array.isArray(element.props.children)
    ? element.props.children
    : [element.props.children];
  return children.flatMap(buttons);
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
function mount(hasRows = true) {
  let viewer = owner;
  let cursor = 0;
  const slots: unknown[] = [];
  let mountEffect: (() => void | (() => void)) | undefined;
  const action = vi.fn<(owner: string) => Promise<ClearHistoryReceipt>>();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useRef(initial: unknown) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      useState(initial: unknown) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [
          slots[index],
          (next: unknown) => {
            slots[index] = next;
          },
        ];
      },
      useEffect(run: () => void | (() => void)) {
        mountEffect = run;
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => viewer },
    './search-actions': { clearSearchHistory: action },
  };
  const target = {} as typeof import('./ClearHistory');
  const evaluate = compileFunction(output, ['exports', 'require']) as (
    out: typeof target,
    require: (name: string) => unknown,
  ) => void;
  evaluate(target, (name) => {
    if (!(name in deps)) throw Error('Unexpected recent history fixture');
    return deps[name];
  });
  function render() {
    cursor = 0;
    return target.RecentHistory({
      owner,
      reviewHref,
      hasRows,
      children: jsx('ul', { children: jsx('li', { children: privateText }) }),
    });
  }
  function button(label: string) {
    const match = buttons(render()).find((element) => element.props.children === label);
    if (!match) throw Error('Missing synthetic history control ' + label);
    return match.props;
  }
  return {
    action,
    button,
    html: () => renderToStaticMarkup(render()),
    hydrate: () => mountEffect?.(),
    viewer: (id: string) => {
      viewer = id;
    },
  };
}

it('SSR does not permit early clear; confirmation and cancellation preserve current history without writes', () => {
  const f = mount();
  expect(f.html()).toContain(privateText);
  expect(f.button('search.clearHistory').disabled).toBe(true);
  f.button('search.clearHistory').onClick?.();
  expect(f.html()).not.toContain('search.clearConfirm');
  f.hydrate();
  expect(f.button('search.clearHistory').disabled).toBe(false);
  f.button('search.clearHistory').onClick?.();
  expect(f.html()).toContain('search.clearConfirm');
  expect(f.html()).toContain(privateText);
  f.button('search.keepIt').onClick?.();
  expect(f.html()).toContain(privateText);
  expect(f.action).not.toHaveBeenCalled();
});
it.each(['confirmed', 'unconfirmed'] as const)(
  'one exact current own mutation retires old private list until explicit current review %s',
  async (kind) => {
    const f = mount(),
      result = deferred<ClearHistoryReceipt>();
    f.action.mockReturnValueOnce(result.promise);
    f.html();
    f.hydrate();
    f.button('search.clearHistory').onClick?.();
    const stale = f.button('search.clear');
    stale.onClick?.();
    stale.onClick?.();
    expect(f.action).toHaveBeenCalledExactlyOnceWith(owner);
    expect(f.html()).not.toContain(privateText);
    expect(f.html()).toContain('search.clearing');
    expect(f.html()).not.toContain('search.historyEmpty');
    result.resolve({ kind });
    await settle();
    expect(f.html()).toContain(
      kind === 'confirmed' ? 'search.historyClearConfirmed' : 'search.historyClearUnconfirmed',
    );
    expect(f.html()).toContain(`href="${reviewHref}"`);
    expect(f.html()).not.toContain(privateText);
    expect(f.html()).not.toContain('search.historyEmpty');
    expect(f.html()).not.toContain('search.clearHistory');
    stale.onClick?.();
    expect(f.action).toHaveBeenCalledTimes(1);
  },
);
it('changed current owner retires private list and late receipt permanently on old component', async () => {
  const f = mount(),
    pending = deferred<ClearHistoryReceipt>();
  f.action.mockReturnValueOnce(pending.promise);
  f.html();
  f.hydrate();
  f.button('search.clearHistory').onClick?.();
  f.button('search.clear').onClick?.();
  f.viewer(other);
  expect(f.html()).toContain('search.historyUnavailable');
  expect(f.html()).not.toContain(privateText);
  pending.resolve({ kind: 'confirmed' });
  await settle();
  f.viewer(owner);
  expect(f.html()).toContain('search.historyUnavailable');
  expect(f.html()).not.toContain('search.historyClearConfirmed');
  expect(f.html()).not.toContain(privateText);
  expect(f.action).toHaveBeenCalledOnce();
});
it('only genuine authorized empty displays empty, no clear action', () => {
  const f = mount(false);
  expect(f.html()).toContain('search.historyEmpty');
  expect(f.html()).not.toContain(privateText);
  expect(f.html()).not.toContain('search.clearHistory');
  f.viewer(other);
  expect(f.html()).toContain('search.historyUnavailable');
  expect(f.html()).not.toContain('search.historyEmpty');
});
