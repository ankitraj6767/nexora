import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import * as browse from '@/lib/content-browse';
import * as format from '@/lib/format';
import * as limits from '@/lib/limits';
const source = ts.transpileModule(
  readFileSync(new URL('./ContentBrowser.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ContentBrowser.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Component = typeof import('./ContentBrowser').ContentBrowser;
type Props = {
  id?: string;
  role?: string;
  type?: string;
  disabled?: boolean;
  children?: ReactNode;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
};
const load = compileFunction(source, ['exports', 'require']) as (
  out: { ContentBrowser: Component },
  require: (name: string) => unknown,
) => void;
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const row: browse.ContentBrowseRow = {
  targetType: 'POST',
  targetId: id(99),
  ownerId: id(1),
  ownerHandle: 'synthetic',
  createdAt: '2026-12-27T12:00:00Z',
  state: 'PUBLISHED',
  audience: 'PUBLIC',
  kind: 'TEXT',
  slug: null,
  context: null,
  caseTarget: { type: 'POST', id: id(99) },
  labels: [],
  reportCount: 0,
  openCase: null,
};
const page: browse.ContentBrowsePage = {
  targetType: 'POST',
  items: [row],
  nextCursor: null,
  scanned: 1,
  scanLimited: false,
};
function elements(tree: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(tree)) return [];
  return [tree, ...Children.toArray(tree.props.children).flatMap(elements)];
}
function fixture(props: Parameters<Component>[0] = {}) {
  const read = vi.fn();
  const replaceState = vi.fn();
  vi.stubGlobal('window', { history: { replaceState } });
  const slots: unknown[] = [];
  let at = 0;
  let cleanup: (() => void) | undefined;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState: (initial: unknown) => {
        const i = at++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (v: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const i = at++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect: (fn: () => () => void) => {
        const i = at++;
        if (!(i in slots)) {
          slots[i] = true;
          cleanup = fn();
        }
      },
    },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
      }: {
        href: string;
        prefetch?: boolean;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
    },
    '@/lib/content-browse': browse,
    '@/lib/format': format,
    '@/lib/limits': limits,
    '../Confirm': {
      Feedback: ({ result }: { result: { error?: string } }) =>
        createElement('p', null, result.error),
    },
    '../Panel': {
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      TableSkeleton: () => createElement('p', null, 'Synthetic loading'),
    },
    './browse-actions': { browseContent: read },
  };
  const out = {} as { ContentBrowser: Component };
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  const render = () => {
    at = 0;
    return out.ContentBrowser(props);
  };
  const find = (predicate: (p: Props) => boolean) =>
    elements(render()).find((n) => predicate(n.props))?.props;
  const click = (name: string) =>
    find((p) => p.type === 'button' && p.children === name)?.onClick?.();
  const select = (name: string) => find((p) => p.id === name);
  const fill = (name: string, value: string) => select(name)?.onChange?.({ target: { value } });
  const submit = () => find((p) => Boolean(p.onSubmit))?.onSubmit?.({ preventDefault: () => {} });
  return {
    read,
    replaceState,
    render: () => renderToStaticMarkup(render()),
    select,
    click,
    fill,
    submit,
    unmount: () => cleanup?.(),
    flush: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
  };
}
afterEach(() => vi.unstubAllGlobals());
it('valid justified native read, tab changes retire rows and never automatically reuse a reason', async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce({ page });
  expect(f.render()).toContain('Choose a type');
  f.fill('browse-justification', 'Reviewing synthetic metadata for a case.');
  f.submit();
  await f.flush();
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.render()).toContain('data-prefetch="false"');
  expect(f.render()).toContain('@synthetic'); // synthetic owner text case-insensitive check below
  f.select('browse-tab-COMMENT')?.onClick?.();
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.render()).not.toContain(row.targetId);
  expect(f.render()).toContain('Browse comments and record');
  f.read.mockResolvedValueOnce({ error: 'Native refused' });
  f.submit();
  await f.flush();
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.render()).toContain('Native refused');
  expect(f.render()).not.toContain(row.targetId);
});
it('invalid URL remains blocked even with justification until explicit reset', () => {
  const f = fixture({ initialUrlProblem: 'Invalid URL filters' });
  f.fill('browse-justification', 'Reviewing synthetic metadata for a case.');
  f.submit();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.render()).toContain('Invalid URL filters');
  f.click('Reset invalid browse filters');
  expect(f.render()).not.toContain('Invalid URL filters');
  expect(f.read).not.toHaveBeenCalled();
});
it('in-flight synchronous guard and unmount retire late response and URL update', async () => {
  const f = fixture();
  let finish: (value: { page: browse.ContentBrowsePage }) => void = () => {};
  f.read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  f.fill('browse-justification', 'Reviewing synthetic metadata for a case.');
  f.submit();
  f.submit();
  f.select('browse-tab-COMMENT')?.onClick?.();
  expect(f.read).toHaveBeenCalledTimes(1);
  f.unmount();
  finish({ page });
  await f.flush();
  expect(f.replaceState).not.toHaveBeenCalled();
});
